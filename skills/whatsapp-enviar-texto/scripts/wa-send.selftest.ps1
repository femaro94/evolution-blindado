#requires -version 7
<#
  Autoteste do wa-send.ps1 sem servidor real: um HttpListener em 127.0.0.1 faz o papel da Evolution
  e o motor roda como processo filho, com HOME temporario (nunca le a configuracao do usuario).
  Uso: pwsh -NoProfile -File skills/whatsapp-enviar-texto/scripts/wa-send.selftest.ps1   -> exit 0 = tudo passou
#>
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$script:Total = 0
$script:Falhas = 0
function Check([string]$Nome, [bool]$Ok, $Obtido = '') {
  $script:Total++
  if ($Ok) { Write-Output "ok    $Nome" } else { $script:Falhas++; Write-Output "FALHA $Nome -> obtido: $Obtido" }
}

$send = Join-Path $PSScriptRoot 'wa-send.ps1'
$tmpHome = Join-Path ([IO.Path]::GetTempPath()) ('wa-send-home-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmpHome | Out-Null

# porta livre em 127.0.0.1 (HttpListener nao aceita porta 0)
$tl = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $tl.Start(); $port = $tl.LocalEndpoint.Port; $tl.Stop()
$listener = [Net.HttpListener]::new()
$listener.Prefixes.Add("http://127.0.0.1:$port/")
$listener.Start()
$script:pending = $listener.GetContextAsync()

function Send-Json($Ctx, [int]$Code, [string]$Json) {
  $b = [Text.Encoding]::UTF8.GetBytes($Json)
  $Ctx.Response.StatusCode = $Code
  $Ctx.Response.ContentType = 'application/json'
  $Ctx.Response.OutputStream.Write($b, 0, $b.Length)
  $Ctx.Response.Close()
}

# Roda o motor e atende cada requisicao dele. $Responder devolve $true se respondeu;
# sem resposta, a requisicao fica presa ate o motor sair (servidor lento).
function Invoke-Send([string[]]$Arguments, [scriptblock]$Responder) {
  $psi = [Diagnostics.ProcessStartInfo]::new([Environment]::ProcessPath)
  foreach ($a in @('-NoProfile', '-File', $send) + $Arguments) { $psi.ArgumentList.Add($a) }
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.UseShellExecute = $false
  $psi.Environment['EVOLUTION_BASE_URL'] = "http://127.0.0.1:$port"
  $psi.Environment['EVOLUTION_API_KEY'] = 'chave-de-teste'
  [void]$psi.Environment.Remove('EVOLUTION_INSTANCE')
  $psi.Environment[$(if ($IsWindows) { 'USERPROFILE' } else { 'HOME' })] = $tmpHome
  $p = [Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEndAsync()
  $err = $p.StandardError.ReadToEndAsync()
  $hits = [Collections.Generic.List[string]]::new()
  $held = [Collections.Generic.List[object]]::new()
  $limite = (Get-Date).AddSeconds(60)
  while ($true) {
    if ($script:pending.Wait(100)) {
      $ctx = $script:pending.Result
      $script:pending = $listener.GetContextAsync()
      $hits.Add($ctx.Request.Url.AbsolutePath)
      if (-not (& $Responder $ctx)) { $held.Add($ctx) }
      continue
    }
    if ($p.HasExited) { break }
    if ((Get-Date) -gt $limite) { $p.Kill(); break }
  }
  foreach ($c in $held) { try { $c.Response.Abort() } catch { } }
  $p.WaitForExit()
  [pscustomobject]@{ Exit = $p.ExitCode; Out = ($out.Result + $err.Result).Trim(); Hits = $hits.ToArray() }
}

$jid = '5500900000001@s.whatsapp.net'
try {
  $r = Invoke-Send @('-To', $jid, '-Text', 'teste') { $true }
  Check 'sem instancia: ERRO, exit 1 e nenhuma requisicao' ($r.Exit -eq 1 -and $r.Out -like 'ERRO:*' -and $r.Hits.Count -eq 0) "exit=$($r.Exit) hits=$($r.Hits.Count) $($r.Out)"

  $r = Invoke-Send @('-To', $jid, '-Text', 'teste', '-Instance', 'minha_instancia') { param($c) Send-Json $c 429 '{"error":"Too Many Requests"}'; $true }
  Check '429 no sendText: ERRO com exatamente 1 requisicao' ($r.Exit -eq 1 -and $r.Out -like 'ERRO:*' -and $r.Hits.Count -eq 1 -and $r.Hits[0] -eq '/message/sendText/minha_instancia') "exit=$($r.Exit) hits=$($r.Hits -join ',') $($r.Out)"

  $r = Invoke-Send @('-To', $jid, '-Text', 'teste', '-Instance', 'minha_instancia') { param($c) Send-Json $c 413 '{"error":"Request Entity Too Large"}'; $true }
  Check '413 no sendText: ERRO com exatamente 1 requisicao' ($r.Exit -eq 1 -and $r.Out -like 'ERRO: HTTP 413*' -and $r.Hits.Count -eq 1 -and $r.Hits[0] -eq '/message/sendText/minha_instancia') "exit=$($r.Exit) hits=$($r.Hits -join ',') $($r.Out)"

  $r = Invoke-Send @('-To', $jid, '-Text', 'teste', '-Instance', 'minha_instancia', '-TimeoutSec', '2') { $false }
  Check 'sendText mais lento que -TimeoutSec 2: ERRO com exatamente 1 requisicao' ($r.Exit -eq 1 -and $r.Out -like 'ERRO:*' -and $r.Hits.Count -eq 1 -and $r.Hits[0] -eq '/message/sendText/minha_instancia') "exit=$($r.Exit) hits=$($r.Hits -join ',') $($r.Out)"

  $r = Invoke-Send @('-To', '+55 00 91234-5678', '-Text', 'teste', '-Instance', 'minha_instancia', '-DryRun') {
    param($c) Send-Json $c 200 '[{"exists":true,"jid":"5500912345678@s.whatsapp.net","number":"5500912345678"}]'; $true
  }
  $envios = @($r.Hits | Where-Object { $_ -like '/message/*' })
  Check '-DryRun: linha DRYRUN sem chamar /message/' ($r.Exit -eq 0 -and $r.Out -like 'DRYRUN*' -and $envios.Count -eq 0 -and $r.Hits.Count -eq 1) "exit=$($r.Exit) hits=$($r.Hits -join ',') $($r.Out)"
} finally {
  $listener.Stop()
  $listener.Close()
  [IO.Directory]::Delete($tmpHome, $true)
}

Write-Output ''
Write-Output "$($script:Total - $script:Falhas)/$($script:Total) passaram"
if ($script:Falhas -gt 0) { exit 1 }
exit 0
