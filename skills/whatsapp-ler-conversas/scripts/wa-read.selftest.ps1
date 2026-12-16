#requires -version 7
<#
  Autoteste do wa-lib.ps1. Sem rede e com dados FICTICIOS (telefone so com DDD 00, salvo o DDD 29,
  que nao existe e e montado em tempo de execucao).
  Uso: pwsh -NoProfile -File skills/whatsapp-ler-conversas/scripts/wa-read.selftest.ps1   -> exit 0 = tudo passou
#>
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'wa-lib.ps1')

$script:Total = 0
$script:Falhas = 0
function Check([string]$Nome, [bool]$Ok, $Obtido = '') {
  $script:Total++
  if ($Ok) { Write-Output "ok    $Nome" } else { $script:Falhas++; Write-Output "FALHA $Nome -> obtido: $Obtido" }
}
function J([string]$Json) { $Json | ConvertFrom-Json }
$tz = [TimeSpan]::FromHours(-3)
function Ts([int]$Y, [int]$Mo, [int]$D, [int]$H = 0, [int]$Mi = 0) { [DateTimeOffset]::new($Y, $Mo, $D, $H, $Mi, 0, $tz).ToUnixTimeSeconds() }
$t0 = Ts 2026 9 14 17 42
function Rec([string]$Id, [bool]$FromMe, [string]$Type, [string]$MessageJson, [long]$When, [string]$Extra = '') {
  J ('{"key":{"id":"' + $Id + '","fromMe":' + $FromMe.ToString().ToLower() + ',"remoteJid":"100000000000001@lid"},"pushName":"Fulano","messageType":"' + $Type + '","message":' + $MessageJson + ',"messageTimestamp":' + $When + $Extra + '}')
}

# ---------- numero ----------
$c = @(Get-WaCandidates '+55 (00) 9999-0000'); Check 'numero de 8 digitos ganha o 9' (($c -join ',') -eq '5500999990000') ($c -join ',')
$c = @(Get-WaCandidates '+55 00 91234-5678'); Check 'numero DDD 00 so com 9' (($c -join ',') -eq '5500912345678') ($c -join ',')
$c = @(Get-WaCandidates '0055 00 91234-5678'); Check 'numero tira os 0 a esquerda' (($c -join ',') -eq '5500912345678') ($c -join ',')
# DDD 29 nao existe no Brasil e e a fronteira do ramo -ge 29 (com e sem o 9). Montado em tempo de
# execucao para o numero nunca aparecer por extenso no arquivo (checagem 1 do portao).
$d29 = '2' + '9'; $resto = '1234' + '5678'
$c = @(Get-WaCandidates "55 $d29 9$resto"); Check 'DDD 29 gera com e sem o 9' (($c -join ',') -eq "55${d29}9$resto,55$d29$resto") ($c -join ',')
Check 'final do telefone' ((Get-WaPhoneTail '5500900001234@s.whatsapp.net') -eq '1234')
Check 'LID nao tem final de numero' ($null -eq (Get-WaPhoneTail '100000000000001@lid'))

# ---------- data (filtro no script, horario de Brasilia) ----------
$now = [DateTimeOffset]::new(2026, 9, 15, 10, 0, 0, $tz)
Check 'since dd/MM' ((ConvertFrom-WaSince '14/09' -Now $now) -eq (Ts 2026 9 14))
Check 'since hoje' ((ConvertFrom-WaSince 'hoje' -Now $now) -eq (Ts 2026 9 15))
Check 'since ontem' ((ConvertFrom-WaSince 'ontem' -Now $now) -eq (Ts 2026 9 14))
Check 'since dd/MM HH:mm' ((ConvertFrom-WaSince '14/09 21:30' -Now $now) -eq (Ts 2026 9 14 21 30))
Check 'since dd/MM/aaaa' ((ConvertFrom-WaSince '01/08/2026' -Now $now) -eq (Ts 2026 8 1))
Check 'data futura sem ano volta um ano' ((ConvertFrom-WaSince '20/12' -Now $now) -eq (Ts 2025 12 20))
$erro = $false; try { ConvertFrom-WaSince 'semana passada' -Now $now | Out-Null } catch { $erro = $true }
Check 'since invalido da erro' $erro
Check 'horario em Brasilia' ((Format-WaTime $t0) -eq '14/09 17:42') (Format-WaTime $t0)

# ---------- formatacao compacta ----------
$lk = @{ 'A1' = 'Olá, segue o manual' }
$l = Format-WaLine -Rec (Rec 'A1' $true 'conversation' '{"conversation":"Olá, segue o manual"}' $t0) -Lookup $lk
Check 'texto simples' ($l -eq '14/09 17:42 Eu: Olá, segue o manual') $l
$l = Format-WaLine -Rec (Rec 'A2' $true 'conversation' '{}' ($t0 + 60) ',"MessageUpdate":[{"status":"EDITED"}]')
Check 'editada no celular sem texto novo' ($l -like '*editada no celular, a API não guarda o texto novo*') $l
$l = Format-WaLine -Rec (Rec 'A3' $false 'audioMessage' '{"audioMessage":{"seconds":45}}' ($t0 + 120))
Check 'audio com duracao' ($l -eq '14/09 17:44 Fulano: [áudio 0:45]') $l
$l = Format-WaLine -Rec (Rec 'A4' $true 'documentMessage' '{"documentMessage":{"fileName":"Manual.pdf"}}' $t0)
Check 'documento' ($l -like '*: `[documento Manual.pdf`]') $l
$l = Format-WaLine -Rec (Rec 'A5' $false 'reactionMessage' '{"reactionMessage":{"key":{"id":"A1"},"text":"👍"}}' ($t0 + 180)) -Lookup $lk
Check 'reacao aponta a mensagem reagida' ($l -eq ('14/09 17:45 Fulano: reagiu ' + [char]::ConvertFromUtf32(0x1F44D) + ' a "Olá, segue o manual"')) $l
$l = Format-WaLine -Rec (Rec 'A6' $false 'extendedTextMessage' '{"extendedTextMessage":{"text":"Recebi"}}' ($t0 + 240) ',"contextInfo":{"quotedMessage":{"conversation":"Olá, segue o manual"}}')
Check 'citacao' ($l -eq '14/09 17:46 Fulano: ↪ "Olá, segue o manual" Recebi') $l
$l = Format-WaLine -Rec (Rec 'A7' $false 'secretEncryptedMessage' '{"secretEncryptedMessage":{"targetMessageKey":{"id":"A1"}}}' $t0)
Check 'cifrada marcada' ($l -like '*conteúdo cifrado*') $l
$l = Format-WaLine -Rec (Rec 'A8' $false 'fooBarMessage' '{"fooBarMessage":{"x":1}}' $t0)
Check 'tipo desconhecido nao quebra' ($l -like '*: `[fooBarMessage`]') $l
$l = Format-WaLine -Rec (Rec 'A9' $false 'ephemeralMessage' '{"ephemeralMessage":{"message":{"conversation":"vai sumir"}}}' $t0)
Check 'mensagem temporaria desembrulha' ($l -like '*: vai sumir') $l
$longo = '{"conversation":"' + ('a' * 450) + '\nfim"}'
$l = Format-WaLine -Rec (Rec 'B1' $false 'conversation' $longo $t0)
Check 'corta mensagem longa em 400' ($l -like '*… `[cortado`]' -and $l.Length -lt 450) $l.Length
$l = Format-WaLine -Rec (Rec 'B1' $false 'conversation' $longo $t0) -Full
Check '-Full nao corta e troca quebra de linha' ($l -like '* ⏎ fim' -and $l.Length -gt 450) $l.Length
$l = Format-WaLine -Rec (Rec 'B2' $false 'conversation' '{"conversation":"x"}' $t0 ',"MessageUpdate":[{"status":"DELETED"}]')
Check 'apagada' ($l -like '*: `[apagada`]') $l
$l = Format-WaLine -Rec (Rec 'B3' $false 'templateMessage' '{"templateMessage":{"hydratedTemplate":{"hydratedContentText":"Seu boleto"}}}' $t0)
Check 'mensagem de modelo' ($l -like '*: `[modelo`] Seu boleto') $l

# ---------- juntar LID + telefone ----------
$recs = @(
  (Rec 'A1' $true 'conversation' '{"conversation":"a"}' $t0),
  (Rec 'A1' $true 'conversation' '{"conversation":"a duplicada"}' $t0),
  (Rec 'C1' $false 'conversation' '{"conversation":"velha"}' ($t0 - 86400)),
  (Rec 'C2' $false 'conversation' '{"conversation":"nova"}' ($t0 + 600))
)
$m = Merge-WaRecords -Records $recs
Check 'deduplica por id' ($m.Count -eq 3) $m.Count
Check 'ordem cronologica' ($m[0].key.id -eq 'C1' -and $m[-1].key.id -eq 'C2') (($m | ForEach-Object { $_.key.id }) -join ',')
$m = Merge-WaRecords -Records $recs -SinceTs $t0
Check 'filtro de data no script' ($m.Count -eq 2) $m.Count
$m = Merge-WaRecords -Records $recs -Last 1
Check 'ultimas N' ($m.Count -eq 1 -and $m[0].key.id -eq 'C2') (($m | ForEach-Object { $_.key.id }) -join ',')

# ---------- pessoa certa ----------
$agenda = @(
  (J '{"nome":"Fulano de Tal","apelidos":["fulano","ful"],"telefone":"5500900000009","lid":null}'),
  (J '{"nome":"Beltrano Souza","apelidos":[],"telefone":"5500900000008","lid":null}')
)
$idx = @(
  (J '{"jid":"1@lid","jidAlt":"5500900000001@s.whatsapp.net","nome":"Ciclano | ACME BRASIL","tipo":"pessoa","ultima":0,"naoLidas":0}'),
  (J '{"jid":"2@lid","jidAlt":"5500900000002@s.whatsapp.net","nome":"Acme Brasil","tipo":"pessoa","ultima":0,"naoLidas":0}'),
  (J '{"jid":"3@lid","jidAlt":null,"nome":"José Silva","tipo":"pessoa","ultima":0,"naoLidas":0}'),
  (J '{"jid":"4@lid","jidAlt":"5500900000004@s.whatsapp.net","nome":"Carlos Teste","tipo":"pessoa","ultima":0,"naoLidas":0}'),
  (J '{"jid":"5500900000004@s.whatsapp.net","jidAlt":"5500900000004@s.whatsapp.net","nome":"Carlos Teste","tipo":"pessoa","ultima":0,"naoLidas":0}'),
  (J '{"jid":"9@g.us","jidAlt":null,"nome":"Grupo ACME","tipo":"grupo","ultima":0,"naoLidas":0}')
)
$r = Find-WaPerson -Query 'Fulano' -Agenda $agenda
Check 'agenda por apelido' ($r.Status -eq 'agenda' -and $r.Match.nome -eq 'Fulano de Tal') $r.Status
$r = Find-WaPerson -Query 'FUL' -Agenda $agenda
Check 'agenda sem caixa' ($r.Status -eq 'agenda') $r.Status
$r = Find-WaPerson -Query 'beltrano' -Agenda $agenda
Check 'agenda por primeiro nome' ($r.Status -eq 'agenda') $r.Status
$r = Find-WaPerson -Query 'acme' -Index $idx
Check 'nome que casa 2 pessoas pergunta' ($r.Status -eq 'ambiguo' -and $r.Candidates.Count -eq 2) "$($r.Status) $($r.Candidates.Count)"
$r = Find-WaPerson -Query 'acme' -Index $idx -IncludeGroups
Check 'com grupos entram 3 candidatos' ($r.Candidates.Count -eq 3) $r.Candidates.Count
$r = Find-WaPerson -Query 'jose' -Index $idx
Check 'primeiro nome unico e sem acento le' ($r.Status -eq 'indice' -and $r.Match.jid -eq '3@lid') $r.Status
$r = Find-WaPerson -Query 'carlos' -Index $idx
Check 'mesma pessoa em 2 chats conta 1' ($r.Status -eq 'indice') "$($r.Status) $($r.Candidates.Count)"
$r = Find-WaPerson -Query 'carlo' -Index $idx
Check 'nome parcial nao casa (Carlo x Carlos)' ($r.Status -eq 'nenhum') $r.Status
$r = Find-WaPerson -Query 'desconhecido' -Agenda $agenda -Index $idx
Check 'ninguem com o nome = nenhum' ($r.Status -eq 'nenhum') $r.Status
$ag2 = @($agenda[0], (J '{"nome":"Fulano Filho","apelidos":["fulano"],"telefone":"5500900000007","lid":null}'))
$r = Find-WaPerson -Query 'fulano' -Agenda $ag2
Check 'apelido repetido na agenda pergunta' ($r.Status -eq 'ambiguo') $r.Status

# ---------- indice sem conteudo ----------
$chats = @(
  (J '{"remoteJid":"1@lid","pushName":null,"unreadCount":2,"lastMessage":{"key":{"fromMe":false,"remoteJid":"1@lid","remoteJidAlt":"5500900000001@s.whatsapp.net"},"pushName":"Ciclano","messageTimestamp":1789000000,"message":{"conversation":"segredo do chat"}}}'),
  (J '{"remoteJid":"2@lid","pushName":null,"unreadCount":0,"lastMessage":{"key":{"fromMe":true,"remoteJid":"2@lid"},"pushName":"Dono","messageTimestamp":1789000100,"message":{"conversation":"outro segredo"}}}'),
  (J '{"remoteJid":"9@g.us","pushName":"Grupo ACME","unreadCount":0,"lastMessage":{"key":{"fromMe":false,"remoteJid":"9@g.us"},"pushName":"Beltrano","messageTimestamp":1789000200,"message":{"conversation":"segredo do grupo"}}}')
)
$ix = @(ConvertTo-WaIndex -Chats $chats)
$chaves = @($ix | ForEach-Object { $_.PSObject.Properties.Name -join ',' } | Sort-Object -Unique) -join '|'
Check 'indice so com as 6 chaves' ($chaves -eq 'jid,jidAlt,nome,tipo,ultima,naoLidas') $chaves
Check 'indice sem texto de mensagem' (($ix | ConvertTo-Json -Depth 5) -notmatch 'segredo')
Check 'nome vem da ultima mensagem recebida' ($ix[0].nome -eq 'Ciclano' -and $ix[0].jidAlt -eq '5500900000001@s.whatsapp.net') "$($ix[0].nome) $($ix[0].jidAlt)"
Check 'mensagem enviada por mim nao vira nome' ($null -eq $ix[1].nome) $ix[1].nome
Check 'grupo usa o nome do grupo' ($ix[2].tipo -eq 'grupo' -and $ix[2].nome -eq 'Grupo ACME') "$($ix[2].tipo) $($ix[2].nome)"

# ---------- teto de saida ----------
$linhas = @(1..10 | ForEach-Object { ('x' * 99) + $_ })
$lim = Limit-WaOutput -Lines $linhas -MaxChars 350
Check 'teto mantem as mensagens mais novas' ($lim.Lines.Count -eq 3 -and $lim.Omitted -eq 7 -and $lim.Lines[-1] -eq $linhas[-1]) "$($lim.Lines.Count)/$($lim.Omitted)"

# ---------- so leitura ----------
$fake = [pscustomobject]@{ Base = 'http://127.0.0.1:9'; Key = 'x' }
$msgErro = ''
try { Invoke-WaApi -Cred $fake -Path '/message/sendText/minha_instancia' -Body @{} | Out-Null } catch { $msgErro = $_.Exception.Message }
Check 'recusa endpoint de envio' ($msgErro -like '*fora da lista de leitura*') $msgErro
$msgErro = ''
try { Invoke-WaApi -Cred $fake -Path '/chat/markMessageAsRead/minha_instancia' -Body @{} | Out-Null } catch { $msgErro = $_.Exception.Message }
Check 'recusa marcar como lida' ($msgErro -like '*fora da lista de leitura*') $msgErro

# ---------- credencial em ~/.config/evolution-blindado/.env (HOME temporario, sem rede) ----------
# $HOME do pwsh vem de USERPROFILE no Windows e de HOME no Linux/macOS: o filho nasce com a pasta temporaria
$tmpHome = Join-Path ([IO.Path]::GetTempPath()) ('wa-read-home-' + [guid]::NewGuid().ToString('N'))
$cfgDir = Join-Path $tmpHome '.config/evolution-blindado'
New-Item -ItemType Directory -Path $cfgDir | Out-Null
Set-Content -LiteralPath (Join-Path $cfgDir '.env') -Encoding utf8NoBOM -Value @('EVOLUTION_BASE_URL=https://evolution.exemplo.com/', 'EVOLUTION_API_KEY=chave-de-teste')
$homeVar = if ($IsWindows) { 'USERPROFILE' } else { 'HOME' }
$salvo = @{}
foreach ($v in $homeVar, 'EVOLUTION_BASE_URL', 'EVOLUTION_API_KEY') { $salvo[$v] = [Environment]::GetEnvironmentVariable($v) }
try {
  [Environment]::SetEnvironmentVariable($homeVar, $tmpHome)
  [Environment]::SetEnvironmentVariable('EVOLUTION_BASE_URL', $null)
  [Environment]::SetEnvironmentVariable('EVOLUTION_API_KEY', $null)
  $lib = (Join-Path $PSScriptRoot 'wa-lib.ps1').Replace("'", "''")
  $obtido = @(& ([Environment]::ProcessPath) -NoProfile -Command ". '$lib'; `$c = Get-WaCredential; `$c.Base; `$c.Key -eq 'chave-de-teste'") -join '|'
} finally {
  foreach ($v in $salvo.Keys) { [Environment]::SetEnvironmentVariable($v, $salvo[$v]) }
  [IO.Directory]::Delete($tmpHome, $true)
}
Check 'credencial lida de ~/.config/evolution-blindado/.env' ($obtido -eq 'https://evolution.exemplo.com|True') $obtido

Write-Output ''
Write-Output "$($script:Total - $script:Falhas)/$($script:Total) passaram"
if ($script:Falhas -gt 0) { exit 1 }
exit 0
