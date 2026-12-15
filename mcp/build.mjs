// Empacota server.mjs em um arquivo único (dist/server.mjs), que o host roda sem npm install,
// e grava em dist/LICENCAS-TERCEIROS.txt a licença de cada pacote embutido, lida do metafile.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const AQUI = dirname(fileURLToPath(import.meta.url));
const SAIDA = "dist/server.mjs";

const { metafile } = await build({
  absWorkingDir: AQUI, // caminhos relativos no bundle: mesmo resultado em qualquer máquina
  entryPoints: ["server.mjs"],
  outfile: SAIDA,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  metafile: true,
  // Tira os comentários do código de terceiros: eles trazem caracteres que o portão barra (checagem 6).
  // As licenças vão para dist/LICENCAS-TERCEIROS.txt.
  minifyWhitespace: true,
  logLevel: "warning",
});

// Pasta de cada pacote de node_modules que entrou no bundle (inclui os transitivos do sdk).
const pastas = new Set();
for (const entrada of Object.keys(metafile.outputs[SAIDA].inputs)) {
  const m = entrada.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (m) pastas.add(m[1]);
}

const blocos = [...pastas].sort().map((pasta) => {
  const dir = join(AQUI, pasta);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const arquivo = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  if (!arquivo) throw new Error(`Sem arquivo de licença em ${pasta}`);
  const texto = readFileSync(join(dir, arquivo), "utf8").replace(/\r\n/g, "\n").trim();
  return `${"=".repeat(72)}\n${pkg.name}@${pkg.version} (${pkg.license})\n${"=".repeat(72)}\n\n${texto}\n`;
});

writeFileSync(
  join(AQUI, "dist/LICENCAS-TERCEIROS.txt"),
  `Pacotes de terceiros embutidos em dist/server.mjs e o texto de licença de cada um.\n\n${blocos.join("\n")}`,
);
console.log(`dist/server.mjs gerado; ${blocos.length} licenças em dist/LICENCAS-TERCEIROS.txt`);
