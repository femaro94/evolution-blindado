#requires -version 7
<#
  wa-send.ps1: envia WhatsApp pela Evolution API SEM usar o MCP.
  Motor unico das skills whatsapp-enviar-texto / -pdf / -audio.

  Por que existe: enviar pela API tem armadilhas conhecidas (9o digito BR,
  numero sem WhatsApp, base64 estourando tokens, mimetype, timeout). Este
  script trata TODAS elas e devolve so 1 linha de status -> pouco token.

  Credenciais: EVOLUTION_BASE_URL e EVOLUTION_API_KEY do ambiente e, se faltarem,
  de ~/.config/evolution-blindado/.env. Nunca hardcoded, nunca impressas.

  Uso:
    pwsh wa-send.ps1 -To <num> -Text "ola"
    pwsh wa-send.ps1 -To <num> -File <arquivo.pdf> [-FileName "Proposta.pdf"] [-Caption "..."]
    pwsh wa-send.ps1 -To <num> -Audio <fala.mp3>   (ou URL https)
  Flags: -Instance <nome> (sem padrão: -Instance ou EVOLUTION_INSTANCE) | -Delay <ms> | -TimeoutSec <s> (padrão 45) | -DryRun | -NoValidate

  Saida: linha unica "OK <jid> id=<msgId>" ou "ERRO: <motivo>". Exit 0/1.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$To,
  [string]$Text,
  [string]$File,
  [string]$FileName,
  [string]$Caption = '',
  [string]$Audio,
  [string]$Instance = $env:EVOLUTION_INSTANCE,
  [int]$Delay = 0,
  [int]$MaxTries = 10,
  [int]$TimeoutSec = 45,
  [switch]$DryRun,
  [switch]$NoValidate,
  # Força mediatype=document mesmo para vídeo e imagem: o arquivo vai como anexo.
  [switch]$AsDocument
)
$ErrorActionPreference = 'Stop'
# Saída em UTF-8 (igual ao wa-read.ps1): acento de mensagem e de nome de arquivo não sai quebrado.
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
function Fail([string]$m) { Write-Output ("ERRO: " + $m); exit 1 }

# --- modo: exatamente um tipo de conteudo ---
$modes = @()
if ($Text) { $modes += 'text' }
if ($File) { $modes += 'pdf' }
if ($Audio) { $modes += 'audio' }
if ($modes.Count -ne 1) { Fail "passe exatamente um conteúdo: -Text, -File ou -Audio" }
$mode = $modes[0]
if (-not $Instance) { Fail "instância ausente: passe -Instance ou defina EVOLUTION_INSTANCE" }

# --- credenciais: env vars -> ~/.config/evolution-blindado/.env ---
# Caminho fixo de propósito: a pasta do plugin muda a cada versão, então nada fica ao lado do script.
$base = $env:EVOLUTION_BASE_URL
$key = $env:EVOLUTION_API_KEY
if (-not $base -or -not $key) {
  $envFile = Join-Path $HOME '.config/evolution-blindado/.env'
  if (Test-Path -LiteralPath $envFile) {
    foreach ($line in Get-Content -LiteralPath $envFile) {
      if ((-not $base) -and $line -match '^\s*EVOLUTION_BASE_URL\s*=\s*(.+?)\s*$') { $base = $Matches[1] }
      elseif ((-not $key) -and $line -match '^\s*EVOLUTION_API_KEY\s*=\s*(.+?)\s*$') { $key = $Matches[1] }
    }
  }
}
if (-not $base -or -not $key) { Fail "credenciais ausentes: defina EVOLUTION_BASE_URL e EVOLUTION_API_KEY ou crie ~/.config/evolution-blindado/.env" }
$base = $base.TrimEnd('/')
$hdr = @{ apikey = $key }

# --- erro de conexao ANTES de o pedido sair (recusada, DNS, rede inalcancavel): refazer nao duplica ---
function Test-NotSent($err) {
  for ($e = $err.Exception; $e; $e = $e.InnerException) {
    if ($e -is [Net.Sockets.SocketException]) {
      return "$($e.SocketErrorCode)" -in 'ConnectionRefused', 'HostNotFound', 'TryAgain', 'NoData', 'NetworkUnreachable', 'HostUnreachable'
    }
  }
  $false
}

# --- POST JSON com UTF-8 explicito (preserva acentos) + retry ate MaxTries em erro transitorio ---
# Transitorio (retenta): erro de conexao antes de enviar, 5xx. Permanente (falha na hora): todo 4xx.
# Envio (/message/*) nunca e refeito apos timeout: o servidor pode ter entregue e so a resposta atrasou.
function Invoke-Evo([string]$path, [hashtable]$body) {
  $json = $body | ConvertTo-Json -Depth 8 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $uri = "$base$path"
  $isSend = $path -like '/message/*'
  $lastErr = ''
  for ($attempt = 1; $attempt -le $MaxTries; $attempt++) {
    $transient = $false
    try {
      $r = Invoke-WebRequest -Uri $uri -Method Post -Headers $hdr `
        -ContentType 'application/json; charset=utf-8' -Body $bytes `
        -TimeoutSec $TimeoutSec -SkipHttpErrorCheck
    } catch {
      $lastErr = "rede/timeout: $($_.Exception.Message)"
      if ($isSend -and -not (Test-NotSent $_)) { Fail "sem resposta do envio em $path ($lastErr). NÃO reenviei, para não duplicar: confira no WhatsApp se chegou" }
      $transient = $true
    }
    if (-not $transient) {
      $code = [int]$r.StatusCode
      if ($code -ge 200 -and $code -lt 300) { return ($r.Content | ConvertFrom-Json) }
      $det = ($r.Content); if ($det -and $det.Length -gt 300) { $det = $det.Substring(0, 300) }
      # permanentes: repetir daria o mesmo erro -> falha imediata com motivo
      if ($code -eq 401 -or $code -eq 403) { Fail "apikey recusada (HTTP $code): apikey inválida ou instância errada" }
      if ($code -eq 404) { Fail "HTTP 404: a instância '$Instance' não existe? Confira o nome" }
      if ($code -eq 400) { Fail "HTTP 400: o servidor recusou o pedido: $det" }
      if ($code -eq 429) { Fail "HTTP 429: o servidor pediu para parar; não insisti, tente mais tarde" }
      if ($code -eq 413) { Fail "HTTP 413: arquivo grande demais para o proxy do servidor; repetir não resolve, envie a mídia por URL (REFERENCIA.md, erro 413)" }
      if ($code -lt 500) { Fail "HTTP $code : $det" }
      # 5xx -> transitorio
      $lastErr = "HTTP $code : $det"; $transient = $true
    }
    if ($attempt -lt $MaxTries) {
      $wait = [math]::Min(800 * $attempt, 5000)   # backoff progressivo, teto 5s
      Start-Sleep -Milliseconds $wait
    }
  }
  Fail "falhou após $MaxTries tentativas em $path : $lastErr"
}

# --- normaliza numero BR e resolve o JID real (so digito -> candidatos -> existe?) ---
function Resolve-Target([string]$raw) {
  $t = $raw.Trim()
  # ja e JID (contato @s.whatsapp.net ou grupo @g.us) -> usa direto
  if ($t -match '@') { return $t }
  $d = ($t -replace '\D', '')                      # so digitos
  if (-not $d) { Fail "destino vazio ou inválido: '$raw'" }
  $d = $d -replace '^0+', ''                        # tira 0 a esquerda (DDD/operadora)
  if ($d.Length -ge 12 -and $d.StartsWith('55')) { $core = $d.Substring(2) } # ja tem DDI 55
  elseif ($d.Length -ge 10 -and $d.Length -le 11) { $core = $d }             # DDD+numero sem 55
  else { return $d }                               # internacional/atipico -> usa como veio
  $ddd = $core.Substring(0, 2)
  $rest = $core.Substring(2)
  $rest8 = if ($rest.Length -ge 9) { $rest.Substring($rest.Length - 8) } else { $rest }
  $cand = New-Object System.Collections.Generic.List[string]
  $cand.Add("55$ddd" + "9$rest8")                  # COM 9 (obrigatorio DDD 11-28)
  if ([int]$ddd -ge 29) { $cand.Add("55$ddd$rest8") } # SEM 9 (contas antigas N/NE/CO)
  $cands = $cand | Select-Object -Unique
  if ($NoValidate) { return $cands[0] }
  # sem validacao nao ha envio: nunca chuta o numero
  try {
    $chk = Invoke-Evo "/chat/whatsappNumbers/$([uri]::EscapeDataString($Instance))" @{ numbers = @($cands) }
  } catch { Fail "não consegui validar o número: $($_.Exception.Message)" }
  foreach ($c in $chk) { if ($c.exists -and $c.jid) { return $c.jid } }
  Fail "nenhum número tem WhatsApp (testei: $($cands -join ', ')): revise o contato, não chuto"
}

# --- le arquivo local -> base64 DENTRO do script (nunca no contexto do modelo) ---
function Get-MediaPayload([string]$src) {
  if ($src -match '^https?://') { return @{ value = $src; kind = 'url' } }
  if (-not (Test-Path -LiteralPath $src)) { Fail "arquivo não encontrado: $src" }
  $bytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $src))
  return @{ value = [Convert]::ToBase64String($bytes); kind = 'file'; bytes = $bytes.Length }
}

$target = Resolve-Target $To
$encInst = [uri]::EscapeDataString($Instance)

switch ($mode) {
  'text' {
    $body = @{ number = $target; text = $Text }
    if ($Delay -gt 0) { $body.delay = $Delay }
    $path = "/message/sendText/$encInst"
    $human = "texto ($($Text.Length) caracteres)"
  }
  'pdf' {
    $m = Get-MediaPayload $File
    $fn = if ($FileName) { $FileName } elseif ($m.kind -eq 'file') { Split-Path $File -Leaf } else { 'documento.pdf' }
    # mimetype E mediatype pela extensao. 'document' chega como anexo (certo para
    # PDF/planilha); video e imagem PRECISAM do mediatype proprio, senao chegam como
    # arquivo para baixar em vez de tocar/aparecer no chat.
    $mime = 'application/octet-stream'; $mtype = 'document'
    switch -regex ($fn.ToLower()) {
      '\.pdf$'      { $mime = 'application/pdf'; break }
      '\.docx?$'    { $mime = 'application/msword'; break }
      '\.xlsx?$'    { $mime = 'application/vnd.ms-excel'; break }
      '\.mp4$'      { $mime = 'video/mp4';       $mtype = 'video'; break }
      '\.(mov|m4v)$' { $mime = 'video/quicktime'; $mtype = 'video'; break }
      '\.webm$'     { $mime = 'video/webm';      $mtype = 'video'; break }
      '\.png$'      { $mime = 'image/png';       $mtype = 'image'; break }
      '\.(jpe?g)$'  { $mime = 'image/jpeg';      $mtype = 'image'; break }
      '\.webp$'     { $mime = 'image/webp';      $mtype = 'image'; break }
    }
    if ($AsDocument) { $mtype = 'document' }
    $body = @{ number = $target; mediatype = $mtype; media = $m.value; fileName = $fn; mimetype = $mime }
    if ($Caption) { $body.caption = $Caption }
    if ($Delay -gt 0) { $body.delay = $Delay }
    $path = "/message/sendMedia/$encInst"
    $tipo = @{ document = 'documento'; video = 'vídeo'; image = 'imagem' }[$mtype]
    $human = if ($m.kind -eq 'file') { "$tipo '$fn' ($([math]::Round($m.bytes/1KB)) KB)" } else { "$tipo '$fn' (url)" }
  }
  'audio' {
    $m = Get-MediaPayload $Audio
    $body = @{ number = $target; audio = $m.value }
    if ($Delay -gt 0) { $body.delay = $Delay }
    $path = "/message/sendWhatsAppAudio/$encInst"
    $human = if ($m.kind -eq 'file') { "áudio ($([math]::Round($m.bytes/1KB)) KB, chega como mensagem de voz)" } else { "áudio (url, chega como mensagem de voz)" }
  }
}

if ($DryRun) {
  Write-Output "DRYRUN [$Instance] -> $target | $human | endpoint $path (NÃO enviado)"
  exit 0
}

$res = Invoke-Evo $path $body
$msgId = $null
if ($res.key) { $msgId = $res.key.id } elseif ($res.messageId) { $msgId = $res.messageId }
Write-Output ("OK [{0}] -> {1} | {2} | id={3}" -f $Instance, $target, $human, ($msgId ?? '?'))
exit 0
