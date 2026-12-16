#requires -version 7
<#
  wa-lib.ps1: funcoes comuns de LEITURA do WhatsApp (Evolution API), sem MCP.
  Carregado por dot-source em wa-read.ps1 e em wa-read.selftest.ps1.

  So leitura: Invoke-WaApi recusa qualquer endpoint fora de $script:WaReadOnlyPaths.
  Nunca imprime a apikey. O wa-send.ps1 NAO usa este arquivo.

  Armadilhas medidas em 15/09/2026 (Evolution 2.3.7, numa conta real) que este codigo trata:
  - findMessages ignora "limit": o tamanho da pagina vem de "offset"; ordem decrescente.
  - 472 de 629 chats sao @lid: buscar o telefone em remoteJid devolve 0.
    remoteJidAlt acha o LID mas perde ~20%; leitura completa so pelo LID.
  - filtro messageTimestamp do servidor devolve 0 em janela recente: a data e filtrada aqui.
  - mensagem editada no celular fica com message vazio + MessageUpdate.status = EDITED.
#>

$script:WaTz = [TimeSpan]::FromHours(-3)   # Brasilia (sem horario de verao desde 2019)
$script:WaReadOnlyPaths = '^/(chat/(findMessages|findChats|findContacts|whatsappNumbers)|instance/connectionState)/'
# credencial, agenda e cache: caminho fixo, fora da pasta do plugin (que muda a cada versao)
$script:WaConfigDir = Join-Path $HOME '.config/evolution-blindado'

# ======================= funcoes puras (sem rede) =======================

function ConvertTo-WaPlain {
  # minusculo, sem acento, espacos colapsados: base de toda comparacao de nome e busca
  param([string]$Text)
  if (-not $Text) { return '' }
  $sb = [Text.StringBuilder]::new()
  foreach ($ch in $Text.Normalize([Text.NormalizationForm]::FormD).ToCharArray()) {
    if ([Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch) -ne [Globalization.UnicodeCategory]::NonSpacingMark) { [void]$sb.Append($ch) }
  }
  ($sb.ToString().ToLowerInvariant() -replace '\s+', ' ').Trim()
}

function Get-WaTokens {
  param([string]$Plain)
  $Plain -split '[^\p{L}\p{N}]+' | Where-Object { $_ }
}

function Get-WaCandidates {
  # Numero BR em qualquer formato -> candidatos com e sem 9o digito (mesma regra do wa-send.ps1)
  param([string]$Raw)
  $d = ($Raw -replace '\D', '') -replace '^0+', ''
  if (-not $d) { return }
  if ($d.Length -ge 12 -and $d.StartsWith('55')) { $core = $d.Substring(2) }
  elseif ($d.Length -in 10, 11) { $core = $d }
  else { return $d }
  $ddd = $core.Substring(0, 2)
  $rest = $core.Substring(2)
  $rest8 = if ($rest.Length -ge 9) { $rest.Substring($rest.Length - 8) } else { $rest }
  $with9 = "55$ddd" + "9$rest8"
  $with9
  if ([int]$ddd -ge 29 -and "55$ddd$rest8" -ne $with9) { "55$ddd$rest8" }   # contas antigas N/NE/CO
}

function Get-WaPhoneTail {
  # 4 ultimos digitos de um JID de telefone; LID e grupo nao tem numero visivel
  param([string]$Jid)
  if (-not $Jid -or $Jid -like '*@lid' -or $Jid -like '*@g.us') { return $null }
  $d = ($Jid -split '@')[0] -replace '\D', ''
  if ($d.Length -lt 4) { return $null }
  $d.Substring($d.Length - 4)
}

function Format-WaTime {
  param($Ts)
  [DateTimeOffset]::FromUnixTimeSeconds([long]$Ts).ToOffset($script:WaTz).ToString('dd/MM HH:mm')
}

function ConvertFrom-WaSince {
  # hoje | ontem | dd/MM | dd/MM/aaaa | dd/MM HH:mm -> unix segundos (horario de Brasilia)
  param([Parameter(Mandatory)][string]$Text, [Nullable[DateTimeOffset]]$Now)
  # o PowerShell desembrulha o Nullable: $Now chega como DateTimeOffset, sem .Value
  $ref = if ($null -ne $Now) { ([DateTimeOffset]$Now).ToOffset($script:WaTz) } else { [DateTimeOffset]::UtcNow.ToOffset($script:WaTz) }
  $today = [DateTimeOffset]::new($ref.Year, $ref.Month, $ref.Day, 0, 0, 0, $script:WaTz)
  $t = $Text.Trim().ToLowerInvariant()
  if ($t -eq 'hoje') { return $today.ToUnixTimeSeconds() }
  if ($t -eq 'ontem') { return $today.AddDays(-1).ToUnixTimeSeconds() }
  if ($t -match '^(\d{1,2})/(\d{1,2})(?:/(\d{4}|\d{2}))?(?:\s+(\d{1,2}):(\d{2}))?$') {
    $g = $Matches
    try {
      $year = if ($g[3]) { if ($g[3].Length -eq 2) { 2000 + [int]$g[3] } else { [int]$g[3] } } else { $ref.Year }
      $hh = if ($g[4]) { [int]$g[4] } else { 0 }
      $mi = if ($g[5]) { [int]$g[5] } else { 0 }
      $dt = [DateTimeOffset]::new($year, [int]$g[2], [int]$g[1], $hh, $mi, 0, $script:WaTz)
    } catch { throw "data inválida em -Since: '$Text'" }
    if (-not $g[3] -and $dt -gt $ref) { $dt = $dt.AddYears(-1) }   # "20/12" em setembro = dezembro passado
    return $dt.ToUnixTimeSeconds()
  }
  throw "data inválida em -Since: '$Text' (use hoje, ontem, dd/MM, dd/MM/aaaa ou dd/MM HH:mm)"
}

function Get-WaSnippet {
  param([string]$Text, [int]$Max = 40)
  if (-not $Text) { return '' }
  $s = ($Text -replace '\s+', ' ').Trim()
  if ($s.Length -le $Max) { return $s }
  $s.Substring(0, $Max).TrimEnd() + '…'
}

function Get-WaDuration {
  param($Seconds)
  if ($null -eq $Seconds -or "$Seconds" -eq '') { return '' }
  $n = [int]$Seconds
  ' {0}:{1:00}' -f [int][math]::Floor($n / 60), ($n % 60)
}

function Get-WaText {
  # Texto legivel de um objeto "message" da Evolution. $null = sem conteudo (edicao, reacao, vazio).
  param($Message, [string]$Type)
  if ($null -eq $Message) { return $null }
  $m = $Message
  foreach ($w in 'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage') {
    if ($m.$w.message) { return Get-WaText -Message $m.$w.message -Type '' }
  }
  if ("$($m.conversation)" -ne '') { return [string]$m.conversation }
  if ($m.extendedTextMessage) { return [string]$m.extendedTextMessage.text }
  if ($m.imageMessage) { return '[imagem]' + $(if ($m.imageMessage.caption) { ' ' + $m.imageMessage.caption }) }
  if ($m.videoMessage) { return '[vídeo' + (Get-WaDuration $m.videoMessage.seconds) + ']' + $(if ($m.videoMessage.caption) { ' ' + $m.videoMessage.caption }) }
  if ($m.ptvMessage) { return '[vídeo-nota' + (Get-WaDuration $m.ptvMessage.seconds) + ']' }
  if ($m.audioMessage) { return '[áudio' + (Get-WaDuration $m.audioMessage.seconds) + ']' }
  if ($m.documentMessage) { return '[documento ' + $m.documentMessage.fileName + ']' + $(if ($m.documentMessage.caption) { ' ' + $m.documentMessage.caption }) }
  if ($m.stickerMessage) { return '[figurinha]' }
  if ($m.locationMessage) { return '[localização' + $(if ($m.locationMessage.name) { ' ' + $m.locationMessage.name }) + ']' }
  if ($m.liveLocationMessage) { return '[localização ao vivo]' }
  if ($m.contactMessage) { return '[contato ' + $m.contactMessage.displayName + ']' }
  if ($m.contactsArrayMessage) { return '[contatos]' }
  if ($m.reactionMessage) { return $null }   # tratada em Format-WaLine
  if ($m.protocolMessage) { if ("$($m.protocolMessage.type)" -in '0', 'REVOKE') { return '[apagou uma mensagem]' } return '[protocolo]' }
  if ($m.secretEncryptedMessage) { return '[conteúdo cifrado, não legível pela API]' }
  foreach ($p in 'pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3') { if ($m.$p) { return '[enquete] ' + $m.$p.name } }
  if ($m.pollUpdateMessage) { return '[voto em enquete]' }
  if ($m.templateMessage) {
    $h = $m.templateMessage.hydratedTemplate ?? $m.templateMessage.hydratedFourRowTemplate
    return ('[modelo] ' + $h.hydratedContentText).TrimEnd()
  }
  if ($m.buttonsMessage) { return '[botões] ' + $m.buttonsMessage.contentText }
  if ($m.interactiveMessage) { return '[interativa] ' + $m.interactiveMessage.body.text }
  if ($m.listMessage) { return '[lista] ' + $m.listMessage.description }
  if ($m.templateButtonReplyMessage) { return '[resposta de botão] ' + $m.templateButtonReplyMessage.selectedDisplayText }
  if ($m.buttonsResponseMessage) { return '[resposta de botão] ' + $m.buttonsResponseMessage.selectedDisplayText }
  if ($m.listResponseMessage) { return '[resposta de lista] ' + $m.listResponseMessage.title }
  if ($m.groupInviteMessage) { return '[convite de grupo ' + $m.groupInviteMessage.groupName + ']' }
  if ($m.placeholderMessage) { return '[mensagem indisponível]' }
  # objeto vazio devolve Name = $null, que passaria no filtro e viraria "[]" (caso real: edicao no celular)
  $names = @($m.PSObject.Properties.Name | Where-Object { $_ -and $_ -ne 'messageContextInfo' })
  if ($names.Count -eq 0) { return $null }
  if ($Type -and $Type -notin 'conversation', 'extendedTextMessage') { return "[$Type]" }
  "[$($names[0])]"
}

function Format-WaLine {
  # 1 registro -> "dd/MM HH:mm Quem: texto". $Lookup = id -> texto, para reacao apontar a mensagem.
  param([Parameter(Mandatory)]$Rec, [hashtable]$Lookup = @{}, [switch]$Full, [int]$MaxLen = 400)
  $when = Format-WaTime $Rec.messageTimestamp
  $who = if ($Rec.key.fromMe) { 'Eu' } elseif ($Rec.pushName) { [string]$Rec.pushName } else { 'Contato' }
  $m = $Rec.message
  $updates = @($Rec.MessageUpdate | Where-Object { $_ } | ForEach-Object { [string]$_.status })
  if ($m.reactionMessage) {
    $emoji = [string]$m.reactionMessage.text
    $tid = [string]$m.reactionMessage.key.id
    $alvo = if ($tid -and $Lookup.ContainsKey($tid)) { '"' + (Get-WaSnippet $Lookup[$tid]) + '"' } else { 'uma mensagem anterior' }
    $body = if ($emoji) { "reagiu $emoji a $alvo" } else { "removeu a reação de $alvo" }
    return "$when ${who}: $body"
  }
  $text = Get-WaText -Message $m -Type $Rec.messageType
  if ($updates -contains 'DELETED') { $text = '[apagada]' }
  elseif ($null -eq $text -or $text -eq '') {
    $text = if ($updates -contains 'EDITED') { '[editada no celular, a API não guarda o texto novo]' } else { '[vazia]' }
  }
  elseif ($updates -contains 'EDITED') { $text += ' (editada)' }
  $text = $text -replace '\r?\n', ' ⏎ '
  if (-not $Full -and $text.Length -gt $MaxLen) { $text = $text.Substring(0, $MaxLen).TrimEnd() + '… [cortado]' }
  $quote = ''
  $q = $Rec.contextInfo.quotedMessage ?? $m.extendedTextMessage.contextInfo.quotedMessage
  if ($q) {
    $qt = Get-WaText -Message $q -Type ''
    if ($qt) { $quote = ' ↪ "' + (Get-WaSnippet $qt) + '"' }
  }
  "$when ${who}:$quote $text"
}

function Merge-WaRecords {
  # junta LID + telefone, deduplica por key.id, filtra data, ordena cronologico, fica com as N ultimas
  param([object[]]$Records, [long]$SinceTs = 0, [int]$Last = 0)
  $seen = @{}
  $keep = [System.Collections.Generic.List[object]]::new()
  foreach ($r in $Records) {
    if ($null -eq $r) { continue }
    $id = [string]$r.key.id
    if ($id) { if ($seen.ContainsKey($id)) { continue }; $seen[$id] = $true }
    if ([long]$r.messageTimestamp -ge $SinceTs) { $keep.Add($r) }
  }
  $sorted = @($keep | Sort-Object { [long]$_.messageTimestamp })
  if ($Last -gt 0 -and $sorted.Count -gt $Last) { $sorted = @($sorted[($sorted.Count - $Last)..($sorted.Count - 1)]) }
  , $sorted
}

function Select-WaDistinct {
  # a mesma pessoa pode ter chat @lid e chat de telefone: conta 1 (chave = telefone, senao JID)
  param([object[]]$Items, [hashtable]$Seen)
  foreach ($c in $Items) {
    if ($null -eq $c) { continue }
    $k = if ($c.jidAlt) { [string]$c.jidAlt } else { [string]$c.jid }
    if (-not $Seen.ContainsKey($k)) { $Seen[$k] = $true; $c }
  }
}

function Find-WaPerson {
  # nome/apelido -> Status agenda | indice | ambiguo | nenhum. Nunca escolhe por palpite.
  param([Parameter(Mandatory)][string]$Query, [object[]]$Agenda = @(), [object[]]$Index = @(), [switch]$IncludeGroups)
  $q = ConvertTo-WaPlain $Query
  $qTok = @(Get-WaTokens $q)
  # 1) agenda: nome inteiro, apelido ou primeiro nome, sempre exatos
  $ag = @(foreach ($c in $Agenda) {
      if ($null -eq $c) { continue }
      $nome = ConvertTo-WaPlain $c.nome
      $names = @($nome) + @(foreach ($a in @($c.apelidos)) { ConvertTo-WaPlain $a })
      $first = @(Get-WaTokens $nome) | Select-Object -First 1
      if (($names -contains $q) -or ($qTok.Count -eq 1 -and $first -eq $q)) { $c }
    })
  if ($ag.Count -eq 1) { return [pscustomobject]@{ Status = 'agenda'; Match = $ag[0]; Candidates = @() } }
  if ($ag.Count -gt 1) { return [pscustomobject]@{ Status = 'ambiguo'; Match = $null; Candidates = $ag } }
  # 2) nomes do WhatsApp: forte = comeca pelas palavras pedidas; fraco = contem as palavras
  $strong = [System.Collections.Generic.List[object]]::new()
  $weak = [System.Collections.Generic.List[object]]::new()
  foreach ($c in $Index) {
    if ($null -eq $c -or -not $c.nome) { continue }
    if ($c.tipo -eq 'grupo' -and -not $IncludeGroups) { continue }
    $n = ConvertTo-WaPlain $c.nome
    $tok = @(Get-WaTokens $n)
    $k = [math]::Min($qTok.Count, $tok.Count)
    $prefix = if ($k -gt 0) { ($tok[0..($k - 1)] -join ' ') } else { '' }
    if ($n -eq $q -or ($k -gt 0 -and $k -eq $qTok.Count -and $prefix -eq ($qTok -join ' '))) { $strong.Add($c) }
    elseif ($qTok.Count -gt 0 -and @($qTok | Where-Object { $tok -contains $_ }).Count -eq $qTok.Count) { $weak.Add($c) }
  }
  $seen = @{}
  $s = @(Select-WaDistinct -Items $strong.ToArray() -Seen $seen)
  $w = @(Select-WaDistinct -Items $weak.ToArray() -Seen $seen)
  if ($s.Count -eq 1 -and $w.Count -eq 0) { return [pscustomobject]@{ Status = 'indice'; Match = $s[0]; Candidates = @() } }
  if (($s.Count + $w.Count) -gt 0) { return [pscustomobject]@{ Status = 'ambiguo'; Match = $null; Candidates = @($s + $w) } }
  [pscustomobject]@{ Status = 'nenhum'; Match = $null; Candidates = @() }
}

function ConvertTo-WaIndex {
  # findChats -> indice local SEM texto de mensagem: jid, jidAlt, nome, tipo, ultima, naoLidas
  param([object[]]$Chats)
  foreach ($c in $Chats) {
    $jid = [string]$c.remoteJid
    if (-not $jid) { continue }
    $lm = $c.lastMessage
    $isGroup = $jid -like '*@g.us'
    $alt = if ($jid -like '*@s.whatsapp.net') { $jid }
    elseif ([string]$lm.key.remoteJidAlt -like '*@s.whatsapp.net') { [string]$lm.key.remoteJidAlt }
    else { $null }
    $nome = [string]$c.pushName
    if (-not $nome -and -not $isGroup -and $lm -and -not $lm.key.fromMe) { $nome = [string]$lm.pushName }   # so de mensagem RECEBIDA
    [pscustomobject][ordered]@{
      jid      = $jid
      jidAlt   = $alt
      nome     = $(if ($nome) { $nome } else { $null })
      tipo     = $(if ($isGroup) { 'grupo' } else { 'pessoa' })
      ultima   = $(if ($lm.messageTimestamp) { [long]$lm.messageTimestamp } else { [long]0 })
      naoLidas = [int]($c.unreadCount ?? 0)
    }
  }
}

function Limit-WaOutput {
  # corta pelo teto de caracteres mantendo as linhas MAIS NOVAS (fim da lista)
  param([string[]]$Lines = @(), [int]$MaxChars = 8000)
  $total = 0
  $keep = [System.Collections.Generic.List[string]]::new()
  for ($i = $Lines.Count - 1; $i -ge 0; $i--) {
    $len = $Lines[$i].Length + 1
    if ($total + $len -gt $MaxChars -and $keep.Count -gt 0) { break }
    $total += $len
    $keep.Insert(0, $Lines[$i])
  }
  [pscustomobject]@{ Lines = $keep.ToArray(); Omitted = $Lines.Count - $keep.Count }
}

# ======================= rede (so leitura) =======================

function Get-WaCredential {
  # variaveis de ambiente -> ~/.config/evolution-blindado/.env
  $base = $env:EVOLUTION_BASE_URL
  $key = $env:EVOLUTION_API_KEY
  if (-not $base -or -not $key) {
    $envFile = Join-Path $script:WaConfigDir '.env'
    if (Test-Path -LiteralPath $envFile) {
      foreach ($line in Get-Content -LiteralPath $envFile) {
        if ((-not $base) -and $line -match '^\s*EVOLUTION_BASE_URL\s*=\s*(.+?)\s*$') { $base = $Matches[1] }
        elseif ((-not $key) -and $line -match '^\s*EVOLUTION_API_KEY\s*=\s*(.+?)\s*$') { $key = $Matches[1] }
      }
    }
  }
  if (-not $base -or -not $key) { throw "credenciais ausentes: defina EVOLUTION_BASE_URL e EVOLUTION_API_KEY ou crie ~/.config/evolution-blindado/.env" }
  [pscustomobject]@{ Base = $base.TrimEnd('/'); Key = $key }
}

function Invoke-WaApi {
  param(
    [Parameter(Mandatory)]$Cred,
    [Parameter(Mandatory)][string]$Path,
    [hashtable]$Body,
    [ValidateSet('GET', 'POST')][string]$Method = 'POST',
    [int]$MaxTries = 5,
    [int]$TimeoutSec = 90
  )
  if ($Path -notmatch $script:WaReadOnlyPaths) { throw "endereço fora da lista de leitura: $Path" }
  $uri = "$($Cred.Base)$Path"
  $hdr = @{ apikey = $Cred.Key }
  $lastErr = ''
  for ($i = 1; $i -le $MaxTries; $i++) {
    $transient = $false
    try {
      if ($Method -eq 'GET') {
        $r = Invoke-WebRequest -Uri $uri -Method Get -Headers $hdr -TimeoutSec $TimeoutSec -SkipHttpErrorCheck
      } else {
        $bytes = [Text.Encoding]::UTF8.GetBytes((($Body ?? @{}) | ConvertTo-Json -Depth 10 -Compress))
        $r = Invoke-WebRequest -Uri $uri -Method Post -Headers $hdr -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec $TimeoutSec -SkipHttpErrorCheck
      }
    } catch { $lastErr = "rede/timeout: $($_.Exception.Message)"; $transient = $true }
    if (-not $transient) {
      $code = [int]$r.StatusCode
      if ($code -ge 200 -and $code -lt 300) { return ($r.Content | ConvertFrom-Json) }
      $det = [string]$r.Content
      if ($det.Length -gt 200) { $det = $det.Substring(0, 200) }
      if ($code -in 401, 403) { throw "apikey recusada (HTTP $code): apikey inválida ou instância de outra conta" }
      if ($code -eq 404) { throw "HTTP 404: a instância não existe neste servidor (confira -Instance e o .env)" }
      if ($code -eq 400) { throw "HTTP 400: $det" }
      $lastErr = "HTTP $code"; $transient = $true
    }
    if ($i -lt $MaxTries) { Start-Sleep -Milliseconds ([math]::Min(800 * $i, 4000)) }
  }
  throw "falhou após $MaxTries tentativas em $Path ($lastErr)"
}

function Get-WaState {
  param([Parameter(Mandatory)]$Cred, [Parameter(Mandatory)][string]$Instance)
  try {
    [string](Invoke-WaApi -Cred $Cred -Method GET -Path "/instance/connectionState/$([uri]::EscapeDataString($Instance))" -MaxTries 2 -TimeoutSec 20).instance.state
  } catch {
    if ($_.Exception.Message -match 'HTTP 40[134]') { throw }
    'desconhecido'
  }
}

function Resolve-WaPhoneJid {
  # numero -> JID de telefone confirmado no whatsappNumbers. Nunca chuta variacao.
  param([Parameter(Mandatory)]$Cred, [Parameter(Mandatory)][string]$Instance, [Parameter(Mandatory)][string]$Raw)
  $cands = @(Get-WaCandidates $Raw)
  if ($cands.Count -eq 0) { throw "número vazio ou inválido: '$Raw'" }
  if ($cands[0].Length -lt 12) { throw "número sem DDD ou incompleto: '$Raw' (passe com DDD)" }
  $res = @(Invoke-WaApi -Cred $Cred -Path "/chat/whatsappNumbers/$([uri]::EscapeDataString($Instance))" -Body @{ numbers = $cands })
  foreach ($c in $res) { if ($c.exists -and $c.jid) { return [string]$c.jid } }
  throw "nenhum número tem WhatsApp (testei: $($cands -join ', ')): revise o contato, não chuto"
}

function Get-WaLid {
  # JID de telefone -> LID (via key.remoteJidAlt). $null se nunca conversaram por LID.
  param([Parameter(Mandatory)]$Cred, [Parameter(Mandatory)][string]$Instance, [string]$PhoneJid)
  if (-not $PhoneJid) { return $null }
  $o = (Invoke-WaApi -Cred $Cred -Path "/chat/findMessages/$([uri]::EscapeDataString($Instance))" -Body @{ where = @{ key = @{ remoteJidAlt = $PhoneJid } }; page = 1; offset = 5 }).messages
  foreach ($r in @($o.records)) { if ([string]$r.key.remoteJid -like '*@lid') { return [string]$r.key.remoteJid } }
  $null
}

function Get-WaMessages {
  # pagina decrescente (offset = tamanho da pagina) ate ter N mensagens ou passar da data
  param(
    [Parameter(Mandatory)]$Cred, [Parameter(Mandatory)][string]$Instance, [Parameter(Mandatory)][string]$Jid,
    [long]$SinceTs = 0, [int]$Need = 0, [int]$MaxPages = 20, [int]$PageSize = 50
  )
  $recs = [System.Collections.Generic.List[object]]::new()
  $total = 0
  $truncated = $false
  $enc = [uri]::EscapeDataString($Instance)
  for ($p = 1; $p -le $MaxPages; $p++) {
    $o = (Invoke-WaApi -Cred $Cred -Path "/chat/findMessages/$enc" -Body @{ where = @{ key = @{ remoteJid = $Jid } }; page = $p; offset = $PageSize }).messages
    if ($p -eq 1) { $total = [int]$o.total }
    $page = @($o.records)
    if ($page.Count -eq 0) { break }
    foreach ($r in $page) { $recs.Add($r) }
    if ($SinceTs -gt 0 -and [long]$page[-1].messageTimestamp -lt $SinceTs) { break }
    if ($SinceTs -le 0 -and $Need -gt 0 -and $recs.Count -ge $Need) { break }
    if ($p -ge [int]$o.pages) { break }
    if ($p -eq $MaxPages) { $truncated = $true }
  }
  [pscustomobject]@{ Records = $recs.ToArray(); Total = $total; Truncated = $truncated }
}
