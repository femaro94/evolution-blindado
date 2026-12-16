---
name: whatsapp-enviar-pdf
description: Envia PDF, documento, planilha, imagem ou vídeo pelo WhatsApp via Evolution API (sendMedia), por script e sem MCP. Use quando pedirem para mandar ou enviar um arquivo, proposta, contrato, boleto, relatório, imagem ou vídeo pelo WhatsApp ou pelo zap.
---

# Enviar arquivo (PDF, documento, imagem, vídeo) no WhatsApp

> É uma tarefa mecânica: um modelo mais leve dá conta.
> Envie arquivo por este motor, nunca por uma tool de envio do MCP. Pelo MCP, o arquivo em base64
> (o arquivo convertido em texto para ir dentro do pedido, cerca de 33% maior) passa pelo contexto
> do modelo. Pelo motor, a conversão é feita dentro do script, o arquivo nunca passa pelo modelo e
> a resposta é uma linha só.
> Se `${CLAUDE_SKILL_DIR}` aparecer sem ser trocado por um caminho (Codex), use a pasta onde está este SKILL.md.

Antes de enviar, leia `${CLAUDE_SKILL_DIR}/../whatsapp-enviar-texto/REFERENCIA.md`: credenciais,
armadilhas de mídia, erros e a receita do 413.

## Comando

```
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/../whatsapp-enviar-texto/scripts/wa-send.ps1" -To "<NUMERO_COM_DDD>" -File "<caminho/proposta.pdf>" -FileName "Proposta.pdf" -Caption "Segue a proposta"
```

`-File` aceita caminho local ou URL https. Nunca leia o arquivo binário para o chat: passe só o
caminho ou a URL.

## As duas armadilhas que mais pegam (detalhe na REFERENCIA)

1. `-FileName` é obrigatório quando `-File` é URL; sem ele, o arquivo chega como `documento.pdf`.
2. O tipo sai da extensão: vídeo e imagem tocam ou aparecem no chat; o resto vai como documento.
   `-AsDocument` força documento.

## Parâmetros

- `-To`: número em qualquer formato ou JID (o identificador do contato ou do grupo no WhatsApp:
  `...@s.whatsapp.net` para contato, `...@g.us` para grupo).
- `-FileName` e `-Caption`: opcionais com arquivo local; `-FileName` obrigatório com URL.
- `-AsDocument`: força documento, sem transcodificação.
- `-Instance`: de qual número sai (sem ele vale `EVOLUTION_INSTANCE`).
- `-DryRun`: mostra destino e tamanho, sem enviar.

## Antes de enviar

- **Efeito externo real. Confirme destinatário e conteúdo antes de enviar**, com o usuário
  (arquivo e legenda). Exceção: envio para o seu próprio número ou `-DryRun`.
- Só troque de `-Instance` se o usuário pedir.
- Saída esperada: `OK [instância] -> <jid> | documento 'Proposta.pdf' (... KB) | id=...`. Em
  `ERRO:`, leia o motivo na REFERENCIA. Arquivo grande que volta `HTTP 413`: siga a receita do 413.
