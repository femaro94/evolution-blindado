---
name: whatsapp-enviar-audio
description: Envia áudio como mensagem de voz pelo WhatsApp via Evolution API (sendWhatsAppAudio), por script e sem MCP. Use quando pedirem para mandar ou enviar um áudio, mensagem de voz, gravação, fala ou TTS pelo WhatsApp ou pelo zap.
---

# Enviar áudio (mensagem de voz) no WhatsApp

> Tarefa mecânica, modelo leve basta.
> Envie áudio por este motor, nunca por uma tool de envio do MCP: pelo MCP o base64 do áudio passa
> pelo contexto do modelo; pelo motor o binário nunca passa pelo modelo e a resposta é uma linha só.
> Se `${CLAUDE_SKILL_DIR}` aparecer sem ser trocado por um caminho (Codex), use a pasta onde está este SKILL.md.

Antes de enviar, leia `${CLAUDE_SKILL_DIR}/../whatsapp-enviar-texto/REFERENCIA.md`: credenciais,
erros e o 413.

## Comando

```
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/../whatsapp-enviar-texto/scripts/wa-send.ps1" -To "<NUMERO_COM_DDD>" -Audio "<caminho/fala.mp3>"
```

`-Audio` aceita caminho local ou URL https (mp3, ogg...). O base64 é feito dentro do script: nunca
carregue o áudio para o contexto. A Evolution converte para OGG/Opus e o áudio chega como mensagem
de voz, não como arquivo anexado. Áudio de TTS: gere e salve o arquivo antes, depois passe o caminho.

Vídeo curto que chegou mudo (menos de 6 segundos): mande o áudio separado por esta skill.

## Parâmetros

- `-To`: número em qualquer formato ou JID; grupo: `...@g.us`.
- `-Instance`: de qual número sai (sem ele vale `EVOLUTION_INSTANCE`).
- `-DryRun`: mostra destino e tamanho, sem enviar.

## Antes de enviar

- **Efeito externo real. Confirme destinatário e conteúdo antes de enviar**, com o usuário (o
  áudio certo). Exceção: envio para o seu próprio número ou `-DryRun`.
- Só troque de `-Instance` se o usuário pedir.
- Saída esperada: `OK [instancia] -> <jid> | audio (... KB, vira voz PTT) | id=...`. Em `ERRO:`,
  leia o motivo na REFERENCIA.
