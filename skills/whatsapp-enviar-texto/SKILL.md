---
name: whatsapp-enviar-texto
description: 'Envia mensagem de texto pelo WhatsApp via Evolution API, por script e sem MCP. Use quando pedirem para mandar, enviar, avisar ou responder por texto no WhatsApp ou no zap (ex.: "manda no zap", "envia mensagem para o fulano", "avisa no WhatsApp").'
---

# Enviar texto no WhatsApp (Evolution, sem MCP)

> É uma tarefa mecânica: um modelo mais leve dá conta.
> Envie por este motor, não por uma tool de envio do MCP: ele devolve uma linha só.
> Antes de enviar, o motor confirma que o número brasileiro com DDD tem WhatsApp.
> JID, `-NoValidate` e número com menos de 10 dígitos, ou com 12 ou mais sem o 55, vão sem essa
> confirmação. JID é o identificador do contato ou do grupo no WhatsApp: `...@s.whatsapp.net` para
> contato, `...@g.us` para grupo.
> Número de 10 ou 11 dígitos é sempre tratado como brasileiro, mesmo se for estrangeiro (como todo
> número de DDI 1): passe número estrangeiro sempre como JID.
> Se `${CLAUDE_SKILL_DIR}` aparecer sem ser trocado por um caminho (Codex), use a pasta onde está este SKILL.md.

Antes de enviar, leia `${CLAUDE_SKILL_DIR}/REFERENCIA.md`: credenciais, normalização do número,
erros e o 413. Ela vale para as 3 skills de envio (abrir uma skill não carrega as outras).

## Comando

```
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/scripts/wa-send.ps1" -To "<NUMERO_COM_DDD>" -Text "<mensagem>"
```

Texto com acento ou com várias linhas: no bash, entre aspas simples; no PowerShell, em here-string
(`@'` ... `'@`). O motor envia em UTF-8 e preserva os acentos.

## Parâmetros

- `-To`: número em qualquer formato (ex.: `5500900000000`) ou JID. O motor normaliza o número e
  confirma o brasileiro com DDD (detalhe na REFERENCIA). Grupo: JID `...@g.us`.
- `-Instance`: de qual número sai. Sem ele vale `EVOLUTION_INSTANCE`; sem os dois, o motor para com `ERRO:`.
- `-DryRun`: valida o destino e mostra o que faria, sem enviar.
- `-TimeoutSec`: espera máxima pela resposta do servidor (padrão 45).

## Antes de enviar

- **Efeito externo real. Confirme destinatário e conteúdo antes de enviar**, com o usuário.
  Exceção: envio para o seu próprio número ou `-DryRun`.
- Só troque de `-Instance` se o usuário pedir: instância errada envia pelo número errado.
- Saída esperada: `OK [instância] -> <jid> | texto (...) | id=...`. Em `ERRO:`, leia o motivo na
  REFERENCIA e não reenvie às cegas.
