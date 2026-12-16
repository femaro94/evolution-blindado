#requires -version 7
<#
  wa-read.ps1: LE conversas do WhatsApp pela Evolution API, SEM MCP, em texto compacto.
  Motor da skill whatsapp-ler-conversas. So leitura: nunca envia, nunca marca como lida.

  Uso:
    pwsh wa-read.ps1 -Who fulano                      ultimas 30 mensagens (agenda -> nomes do WhatsApp)
    pwsh wa-read.ps1 -Who fulano -Since 14/09         desde (hoje | ontem | dd/MM | dd/MM/aaaa | dd/MM HH:mm)
    pwsh wa-read.ps1 -To 5500900000000 -Days 2        numero em qualquer formato, ou JID @lid/@s.whatsapp.net/@g.us
    pwsh wa-read.ps1 -Who fulano -Search manutencao   busca sem acento (janela padrao 30 dias)
    pwsh wa-read.ps1 -Inbox [-Since hoje] [-Preview] [-Groups]
    pwsh wa-read.ps1 -To <numero> -Remember "apelido" [-Last 0]    valida, grava na agenda e le (-Last 0 so grava)
  Flags: -Full (nao corta mensagem longa) | -Refresh (refaz o indice de chats) | -Instance (sem padrão: -Instance ou EVOLUTION_INSTANCE) | -MaxChars 8000

  Exit code:  0 = leu  |  1 = "ERRO: motivo"  |  2 = "PERGUNTAR: ..." (nao leu: pergunte ao usuario, nunca chute)

  Arquivos locais em ~/.config/evolution-blindado/, fora do git: contatos.json (agenda) e
  cache/chats-index-<instancia>.json (nome, JID e horario; nenhum texto de mensagem).
  Credencial: EVOLUTION_BASE_URL e EVOLUTION_API_KEY do ambiente ou de ~/.config/evolution-blindado/.env.
#>
[CmdletBinding()]
param(
  [string]$To,
  [string]$Who,
  [int]$Last = 30,
  [string]$Since,
  [int]$Days = 0,
  [switch]$Full,
  [switch]$Inbox,
  [switch]$Preview,
  [switch]$Groups,
  [string]$Search,
  [string]$Remember,
  [switch]$Refresh,
  [string]$Instance = $env:EVOLUTION_INSTANCE,
  [int]$MaxChars = 8000
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'wa-lib.ps1')

$AgendaPath = Join-Path $script:WaConfigDir 'contatos.json'
$CacheDir = Join-Path $script:WaConfigDir 'cache'
$IndexPath = Join-Path $CacheDir "chats-index-$Instance.json"
$IndexTtlHours = 6
$LastExplicit = $PSBoundParameters.ContainsKey('Last')

function Stop-Ask([string]$Msg) {
  [Console]::Out.WriteLine("PERGUNTAR: " + $Msg)
  exit 2
}

function Get-Agenda {
  if (-not (Test-Path -LiteralPath $AgendaPath)) { return }
  (Get-Content -LiteralPath $AgendaPath -Raw -Encoding utf8 | ConvertFrom-Json).contatos
}

function Save-Agenda([object[]]$Contatos) {
  if (-not (Test-Path -LiteralPath $script:WaConfigDir)) { New-Item -ItemType Directory -Path $script:WaConfigDir | Out-Null }
  [ordered]@{ versao = 1; atualizado_em = (Get-Date -Format 'yyyy-MM-dd HH:mm'); contatos = @($Contatos) } |
    ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $AgendaPath -Encoding utf8NoBOM
}

function Find-AgendaByJid([object[]]$Agenda, [string]$Jid) {
  if (-not $Jid) { return $null }
  $Agenda | Where-Object { ($_.lid -and $_.lid -eq $Jid) -or ($_.telefone -and "$($_.telefone)@s.whatsapp.net" -eq $Jid) } | Select-Object -First 1
}

function Get-Index([switch]$Force) {
  if (-not $Force -and (Test-Path -LiteralPath $IndexPath) -and
    ((Get-Date) - (Get-Item -LiteralPath $IndexPath).LastWriteTime).TotalHours -lt $IndexTtlHours) {
    return [pscustomobject]@{ Index = @((Get-Content -LiteralPath $IndexPath -Raw -Encoding utf8 | ConvertFrom-Json).chats); Chats = $null }
  }
  $chats = @(Invoke-WaApi -Cred $cred -Path "/chat/findChats/$enc" -Body @{})
  $idx = @(ConvertTo-WaIndex -Chats $chats)
  if (-not (Test-Path -LiteralPath $CacheDir)) { New-Item -ItemType Directory -Path $CacheDir | Out-Null }
  [ordered]@{ geradoEm = (Get-Date -Format 'yyyy-MM-dd HH:mm'); instancia = $Instance; chats = $idx } |
    ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $IndexPath -Encoding utf8NoBOM
  [pscustomobject]@{ Index = $idx; Chats = $chats }
}

function Format-Candidate($C) {
  if ($C.PSObject.Properties.Name -contains 'telefone') {
    return "$($C.nome) · final $(Get-WaPhoneTail "$($C.telefone)@s.whatsapp.net") · na agenda"
  }
  $tail = Get-WaPhoneTail $C.jidAlt
  $num = if ($C.tipo -eq 'grupo') { 'grupo' } elseif ($tail) { "final $tail" } else { 'sem número visível' }
  $ult = if ($C.ultima) { Format-WaTime $C.ultima } else { '?' }
  "$($C.nome) · $num · última conversa $ult"
}

function Resolve-Person {
  $p = [pscustomobject]@{ Nome = $null; Lid = $null; Tel = $null; Grupo = $null; Aviso = $null }
  $agenda = @(Get-Agenda)
  if ($To) {
    $t = $To.Trim()
    if ($t -like '*@g.us') { $p.Grupo = $t }
    elseif ($t -like '*@lid') { $p.Lid = $t }
    elseif ($t -like '*@s.whatsapp.net') { $p.Tel = $t }
    else { $p.Tel = Resolve-WaPhoneJid -Cred $cred -Instance $Instance -Raw $t }
    if ($p.Tel -and -not $p.Lid) { $p.Lid = Get-WaLid -Cred $cred -Instance $Instance -PhoneJid $p.Tel }
    $ag = (Find-AgendaByJid $agenda $p.Lid) ?? (Find-AgendaByJid $agenda $p.Tel)
    if ($ag) { $p.Nome = $ag.nome }
    elseif ($p.Grupo -and (Test-Path -LiteralPath $IndexPath)) {
      $g = @((Get-Content -LiteralPath $IndexPath -Raw -Encoding utf8 | ConvertFrom-Json).chats) | Where-Object { $_.jid -eq $p.Grupo } | Select-Object -First 1
      if ($g) { $p.Nome = $g.nome }
    }
    return $p
  }
  if (-not $Who.Trim()) { throw 'nome vazio em -Who' }
  # agenda primeiro (sem rede); depois os nomes do WhatsApp (indice em cache)
  $r = Find-WaPerson -Query $Who -Agenda $agenda
  if ($r.Status -eq 'nenhum') {
    $ix = Get-Index -Force:$Refresh
    $r = Find-WaPerson -Query $Who -Index $ix.Index -IncludeGroups
    if ($r.Status -eq 'nenhum' -and $null -eq $ix.Chats) {   # cache de ate 6 h pode nao ter o chat novo
      $ix = Get-Index -Force
      $r = Find-WaPerson -Query $Who -Index $ix.Index -IncludeGroups
    }
  }
  switch ($r.Status) {
    'agenda' {
      $c = $r.Match
      $p.Nome = $c.nome
      $p.Lid = $c.lid
      if ($c.telefone) { $p.Tel = "$($c.telefone)@s.whatsapp.net" }
      if ($p.Tel -and -not $p.Lid) { $p.Lid = Get-WaLid -Cred $cred -Instance $Instance -PhoneJid $p.Tel }
    }
    'indice' {
      $c = $r.Match
      $p.Nome = $c.nome
      if ($c.tipo -eq 'grupo') { $p.Grupo = $c.jid }
      elseif ($c.jid -like '*@lid') { $p.Lid = $c.jid; $p.Tel = $c.jidAlt }
      else { $p.Tel = $c.jid; $p.Lid = Get-WaLid -Cred $cred -Instance $Instance -PhoneJid $p.Tel }
      $tail = Get-WaPhoneTail $p.Tel
      $p.Aviso = "» achei pelo nome do WhatsApp: $($c.nome)$(if ($tail) { " (final $tail)" }). Se não for essa pessoa, me passa o número."
    }
    'ambiguo' {
      $list = @($r.Candidates)
      $lines = for ($i = 0; $i -lt [math]::Min(3, $list.Count); $i++) { " $($i + 1)) $(Format-Candidate $list[$i])" }
      $mais = if ($list.Count -gt 3) { "`n … e mais $($list.Count - 3)" } else { '' }
      Stop-Ask ("`"$Who`" casa $($list.Count) contatos. Qual deles, ou me passa o número com DDD?`n" + ($lines -join "`n") + $mais)
    }
    default {
      Stop-Ask "não achei `"$Who`" na agenda nem nos nomes do WhatsApp. Me passa o número com DDD (eu valido e gravo na agenda)."
    }
  }
  $p
}

function Invoke-Remember {
  if (-not $To -or $To -match '@') { throw '-Remember exige -To com o número (com DDD)' }
  $tel = Resolve-WaPhoneJid -Cred $cred -Instance $Instance -Raw $To
  $lid = Get-WaLid -Cred $cred -Instance $Instance -PhoneJid $tel
  $digits = ($tel -split '@')[0]
  $alias = ConvertTo-WaPlain $Remember
  $hoje = Get-Date -Format 'yyyy-MM-dd'
  $agenda = @(Get-Agenda)
  $ex = $agenda | Where-Object { $_.telefone -eq $digits -or ($lid -and $_.lid -eq $lid) } | Select-Object -First 1
  if ($ex) {
    $apel = @($ex.apelidos | Where-Object { $_ })
    if ($apel -notcontains $alias) { $apel += $alias }
    $ex | Add-Member -NotePropertyName apelidos -NotePropertyValue $apel -Force
    if ($lid) { $ex | Add-Member -NotePropertyName lid -NotePropertyValue $lid -Force }
    $ex | Add-Member -NotePropertyName conferido_em -NotePropertyValue $hoje -Force
    $msg = "AGENDA: apelido `"$Remember`" somado a $($ex.nome) (final $(Get-WaPhoneTail $tel))"
  } else {
    $agenda += [pscustomobject][ordered]@{ nome = $Remember; apelidos = @($alias); telefone = $digits; lid = $lid; contexto = ''; instancia = $Instance; conferido_em = $hoje }
    $msg = "AGENDA: gravado $Remember (final $(Get-WaPhoneTail $tel)$(if ($lid) { ', com LID' } else { ', sem LID: ainda não houve conversa por LID' }))"
  }
  Save-Agenda $agenda
  Write-Output $msg
}

function Get-SinceTs {
  if ($Since) { return ConvertFrom-WaSince -Text $Since }
  if ($Days -gt 0) { return [DateTimeOffset]::UtcNow.AddDays(-$Days).ToUnixTimeSeconds() }
  [long]0
}

function Invoke-Read {
  $p = Resolve-Person
  $state = Get-WaState -Cred $cred -Instance $Instance
  $sinceTs = [long](Get-SinceTs)
  if ($Search -and $sinceTs -eq 0) { $sinceTs = [DateTimeOffset]::UtcNow.AddDays(-30).ToUnixTimeSeconds() }
  $lastN = if ($Last -gt 0) { $Last } else { 30 }
  $need = if ($Search -or ($sinceTs -gt 0 -and -not $LastExplicit)) { 0 } else { $lastN }

  $all = [System.Collections.Generic.List[object]]::new()
  $total = 0
  $cortou = $false
  foreach ($j in @($p.Grupo, $p.Lid, $p.Tel | Where-Object { $_ } | Select-Object -Unique)) {
    $res = Get-WaMessages -Cred $cred -Instance $Instance -Jid $j -SinceTs $sinceTs -Need $need
    foreach ($r in $res.Records) { $all.Add($r) }
    $total += $res.Total
    if ($res.Truncated) { $cortou = $true }
  }
  $lookup = @{}
  foreach ($r in $all) {
    $tx = Get-WaText -Message $r.message -Type $r.messageType
    if ($r.key.id -and $tx) { $lookup[[string]$r.key.id] = $tx }
  }
  $msgs = Merge-WaRecords -Records $all.ToArray() -SinceTs $sinceTs -Last $need

  $nome = $p.Nome
  if (-not $nome -and -not $p.Grupo) {
    $nome = ($all | Where-Object { -not $_.key.fromMe -and $_.pushName } | Sort-Object { [long]$_.messageTimestamp } -Descending | Select-Object -First 1).pushName
  }
  if (-not $nome) { $nome = if ($p.Grupo) { 'grupo' } else { 'sem nome' } }
  $telJid = $p.Tel ?? ($all | ForEach-Object { [string]$_.key.remoteJidAlt } | Where-Object { $_ -like '*@s.whatsapp.net' } | Select-Object -First 1)
  $tail = Get-WaPhoneTail $telJid
  $ident = @(if ($p.Grupo) { 'grupo' } else { if ($tail) { "final $tail" }; if ($p.Lid) { 'lid' } })
  $identTxt = if ($ident.Count) { ' (' + ($ident -join ' · ') + ')' } else { '' }
  $estado = if ($state -ne 'open') { " · ⚠ instância ${state}: dados podem estar defasados" } else { '' }

  if ($Search) {
    $qq = ConvertTo-WaPlain $Search
    $hits = [System.Collections.Generic.List[int]]::new()
    for ($i = 0; $i -lt $msgs.Count; $i++) {
      $tx = Get-WaText -Message $msgs[$i].message -Type $msgs[$i].messageType
      if ($tx -and (ConvertTo-WaPlain $tx).Contains($qq)) { $hits.Add($i) }
    }
    $desde = Format-WaTime $sinceTs
    if ($hits.Count -eq 0) {
      return "# $nome$identTxt · nenhuma ocorrência de `"$Search`" desde $desde ($($msgs.Count) mensagens lidas)$estado"
    }
    $sel = if ($hits.Count -gt 15) { $hits.GetRange($hits.Count - 15, 15) } else { $hits }
    $out = [System.Collections.Generic.List[string]]::new()
    $out.Add("# $nome$identTxt · $Instance · $($hits.Count) ocorrência(s) de `"$Search`" desde $desde$(if ($hits.Count -gt 15) { ' · mostrando as 15 mais recentes' })$estado")
    if ($cortou) { $out.Add('… janela com mais de 1.000 mensagens: busquei só nas mais recentes') }
    $fim = -1
    foreach ($h in $sel) {
      $a = [math]::Max([math]::Max(0, $h - 1), $fim + 1)
      $b = [math]::Min($msgs.Count - 1, $h + 1)
      if ($fim -ge 0 -and $a -gt $fim + 1) { $out.Add('…') }
      for ($k = $a; $k -le $b; $k++) {
        $out.Add($(if ($k -eq $h) { '» ' } else { '  ' }) + (Format-WaLine -Rec $msgs[$k] -Lookup $lookup -Full:$Full))
      }
      $fim = $b
    }
    return ($out -join "`n")
  }

  $linhas = @($msgs | ForEach-Object { Format-WaLine -Rec $_ -Lookup $lookup -Full:$Full })
  $lim = Limit-WaOutput -Lines $linhas -MaxChars $MaxChars
  $shown = @($lim.Lines)
  $filtro = if ($sinceTs -gt 0) { " desde $(Format-WaTime $sinceTs)" } else { '' }
  $janela = if ($shown.Count -gt 0) { " · $(Format-WaTime $msgs[$lim.Omitted].messageTimestamp) → $(Format-WaTime $msgs[-1].messageTimestamp)" } else { '' }
  $out = [System.Collections.Generic.List[string]]::new()
  $out.Add("# $nome$identTxt · $Instance · $total no chat · $($shown.Count) mostradas$filtro$janela$estado")
  if ($p.Aviso) { $out.Add($p.Aviso) }
  if ($cortou) { $out.Add('… janela com mais de 1.000 mensagens: li só as mais recentes') }
  if ($lim.Omitted -gt 0) { $out.Add("… $($lim.Omitted) mensagens mais antigas cortadas pelo teto de $MaxChars caracteres (use -Since para janela menor)") }
  if ($msgs.Count -eq 0) { $out.Add($(if ($sinceTs -gt 0) { "nenhuma mensagem desde $(Format-WaTime $sinceTs)" } else { 'nenhuma mensagem nesta conversa' })) }
  foreach ($l in $shown) { $out.Add($l) }
  $out -join "`n"
}

function Show-Inbox {
  $ix = Get-Index -Force   # caixa de entrada sempre fresca
  $state = Get-WaState -Cred $cred -Instance $Instance
  $agenda = @(Get-Agenda)
  $s = [long](Get-SinceTs)
  $sinceI = if ($s -gt 0) { $s } else { [DateTimeOffset]::UtcNow.AddDays(-1).ToUnixTimeSeconds() }
  $rows = [System.Collections.Generic.List[object]]::new()
  $gruposOcultos = 0
  foreach ($c in $ix.Chats) {
    $lm = $c.lastMessage
    $ts = [long]($lm.messageTimestamp ?? 0)
    if ($ts -lt $sinceI) { continue }
    $jid = [string]$c.remoteJid
    $isG = $jid -like '*@g.us'
    if ($isG -and -not $Groups) { $gruposOcultos++; continue }
    $alt = if ($jid -like '*@s.whatsapp.net') { $jid } elseif ([string]$lm.key.remoteJidAlt -like '*@s.whatsapp.net') { [string]$lm.key.remoteJidAlt } else { $null }
    $ag = (Find-AgendaByJid $agenda $jid) ?? (Find-AgendaByJid $agenda $alt)
    $nome = if ($ag) { $ag.nome } elseif ($c.pushName) { [string]$c.pushName } elseif (-not $isG -and -not $lm.key.fromMe -and $lm.pushName) { [string]$lm.pushName } else { 'sem nome' }
    $tail = Get-WaPhoneTail $alt
    $ident = if ($isG) { ' [grupo]' } elseif ($tail) { " (final $tail)" } else { '' }
    $nl = [int]($c.unreadCount ?? 0)
    $ult = if ($lm.key.fromMe) { 'Eu' } elseif ($lm.pushName) { ([string]$lm.pushName -split '\s+')[0] } else { 'contato' }
    $line = "$(Format-WaTime $ts) · $nome$ident$(if ($nl -gt 0) { " · $nl não lidas" }) · última: $ult"
    if ($Preview) {
      $tx = if ($lm.message.reactionMessage) { 'reagiu ' + $lm.message.reactionMessage.text } else { Get-WaText -Message $lm.message -Type $lm.messageType }
      if ($tx) { $line += ' · "' + (Get-WaSnippet $tx 60) + '"' }
    }
    $rows.Add([pscustomobject]@{ ts = $ts; line = $line })
  }
  $sorted = @($rows | Sort-Object ts -Descending)
  $head = "# Caixa de entrada · $Instance · $($sorted.Count) conversas com atividade desde $(Format-WaTime $sinceI)"
  if ($sorted.Count -gt 20) { $head += ' · mostrando 20' }
  if ($gruposOcultos) { $head += " · $gruposOcultos grupos ocultos (use -Groups)" }
  if ($state -ne 'open') { $head += " · ⚠ instância ${state}: dados podem estar defasados" }
  $out = [System.Collections.Generic.List[string]]::new()
  $out.Add($head)
  $chars = $head.Length
  foreach ($r in @($sorted | Select-Object -First 20)) {
    if ($chars + $r.line.Length + 1 -gt 3000) { $out.Add('… cortado no teto de 3.000 caracteres'); break }
    $out.Add($r.line)
    $chars += $r.line.Length + 1
  }
  $out -join "`n"
}

try {
  if (-not $Instance) { throw 'instância ausente: passe -Instance ou defina EVOLUTION_INSTANCE' }
  $cred = Get-WaCredential
  $enc = [uri]::EscapeDataString($Instance)
  if ($Inbox) { Show-Inbox; exit 0 }
  if ($Remember) {
    Invoke-Remember
    if ($LastExplicit -and $Last -eq 0) { exit 0 }
  }
  if (-not $To -and -not $Who) { throw 'diga quem ler: -Who <nome> ou -To <número|JID>, ou use -Inbox' }
  Invoke-Read
  exit 0
} catch {
  Write-Output ("ERRO: " + $_.Exception.Message)
  exit 1
}
