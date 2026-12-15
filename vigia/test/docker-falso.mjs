// Docker falso dos testes (não é teste: roda só como executável do vigia).
// Grava os argumentos recebidos, uma linha JSON por chamada, no arquivo de
// DOCKER_FALSO_REGISTRO. Nos comandos de log imprime linhas com dado sensível para o teste
// conferir a redação e, com DOCKER_FALSO_DORME_LOG_MS, demora para estourar o teto. Nos demais
// sai com o código de DOCKER_FALSO_EXIT (padrão 0).
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
const env = process.env;
if (env.DOCKER_FALSO_REGISTRO) appendFileSync(env.DOCKER_FALSO_REGISTRO, `${JSON.stringify(args)}\n`);

if (args.includes('logs')) {
  console.log('mensagem recebida de 5500900001234@s.whatsapp.net');
  console.log('requisição com apikey=valor-falso e token: outro-valor-falso');
  console.error('erro no número 5500912345678');
  console.log('x'.repeat(401));
  const dorme = Number(env.DOCKER_FALSO_DORME_LOG_MS || 0);
  if (dorme) setTimeout(() => {}, dorme);
} else {
  process.exitCode = Number(env.DOCKER_FALSO_EXIT || 0);
}
