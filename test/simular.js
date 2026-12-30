// Conversar no terminal com um fluxo no formato Leona, sem WhatsApp nem Chatwoot.
// npm run simular -- examples/atendimento.json [outro-fluxo.json ...]
// (os fluxos a mais ficam como outrosFluxos da conta: alvo da Conexão de fluxo)
// Comandos: /tempo 30m | 2h | 1d  (avança o relógio) · /foto <url> · /atendente <texto> · /nota #robo · /campos · /sair
import readline from 'node:readline';
import path from 'node:path';
import { carregarGrafo } from '../src/grafo/fluxo.js';
import { montar } from './grafo-falso.js';
import { criarIA } from '../src/grafo/ia.js';

const arquivo = process.argv[2];
if (!arquivo) { console.log('uso: npm run simular -- <fluxo.json>'); process.exit(1); }
const fluxo = carregarGrafo(path.resolve(arquivo));
const outros = Object.fromEntries(process.argv.slice(3).map((a) => [path.basename(a, '.json'), carregarGrafo(path.resolve(a))]));
// templates fictícios: qualquer id de template da Leona vira "template_<id>" (no servidor vem de contas.json)
const templates = new Proxy({}, { get: (_, id) => (typeof id === 'string' ? { nome: `template_${id}`, idioma: 'pt_BR' } : undefined) });
console.log(`\n${fluxo.nome}: ${fluxo.nos.size} blocos`);
fluxo.avisos.forEach((a) => console.log(`  ⚠️  ${a}`));

// IA de verdade no simulador quando há ANTHROPIC_API_KEY no ambiente (sem chave: bloco IA segue desligado)
const ia = process.env.ANTHROPIC_API_KEY ? criarIA({ chave: process.env.ANTHROPIC_API_KEY, log: process.env.SIM_LOG ? console.log : () => {} }) : null;
const env = montar(fluxo, { outros, conta: { templates }, ia });
let mostrados = 0;
const mostrar = () => {
  for (const s of env.saida.slice(mostrados)) {
    if (s.tipo === 'texto') console.log(`🤖 ${s.texto.replace(/\n/g, '\n   ')}${s.citando ? '  (citando)' : ''}`);
    else if (s.tipo === 'midia') console.log(`🤖 [${s.voz ? 'áudio de voz' : s.midia}] ${s.url}${s.legenda ? ` "${s.legenda}"` : ''}`);
    else if (s.tipo === 'menu') console.log(`🤖 ${s.texto}\n   [${s.formato}${s.rotulo ? `: ${s.rotulo}` : ''}]\n${s.opcoes.map((o, i) => `   ${i + 1}. ${o}`).join('\n')}`);
    else if (s.tipo === 'link') console.log(`🤖 ${s.texto}\n   🔗 ${s.url}`);
    else if (s.tipo === 'contato') console.log(`🤖 [contato] ${s.nome} ${s.telefone}`);
    else if (s.tipo === 'reacao') console.log(`🤖 reagiu ${s.emoji}`);
    else if (s.tipo === 'nota') console.log(`📝 nota: ${s.texto}`);
    else if (s.tipo === 'etiquetas') console.log(`🏷️  ${s.etiquetas.join(', ') || '(sem etiquetas)'}`);
    else if (s.tipo === 'status') console.log(`🔀 conversa -> ${s.status}`);
    else if (s.tipo === 'template') console.log(`🤖 [template ${s.nome}] ${s.texto || s.corpo.join(' | ')}${s.botoes.length ? `\n   botões: ${s.botoes.join(', ')}` : ''}`);
    else if (s.tipo === 'notificacao') console.log(`🔔 aviso p/ ${s.telefone}${s.template ? ` (template ${s.template})` : ''}: ${s.texto.replace(/\n/g, ' / ')}`);
    else if (s.tipo === 'equipe') console.log(`👥 equipe ${s.equipe}`);
  }
  mostrados = env.saida.length;
  const st = env.st();
  const ate = st.espera?.ate ? ` até ${new Date(st.espera.ate).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` : '';
  console.log(`   · bloco ${st.no ?? '-'}${st.fluxoAtual ? ` (fluxo ${st.fluxoAtual})` : ''} ${st.espera ? `esperando ${st.espera.tipo}${ate}` : st.modo ?? ''}`);
};

const unidade = { m: 60_000, h: 3_600_000, d: 86_400_000, s: 1000 };
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'você> ' });
rl.prompt();
let fila = Promise.resolve(); // uma linha por vez, na ordem
rl.on('line', (linha) => { fila = fila.then(() => processar(linha)); });
rl.on('close', () => fila.then(() => process.exit(0)));

async function processar(linha) {
  const t = linha.trim();
  if (t === '/sair') return;
  if (t.startsWith('/tempo')) { const [, n, u] = t.match(/(\d+)\s*([smhd])/) ?? [0, 0, 'm']; await env.passar(Number(n) * unidade[u]); }
  else if (t.startsWith('/foto')) await env.cliente(t.split(' ').slice(2).join(' '), { attachments: [{ file_type: 'image', data_url: t.split(' ')[1] ?? 'https://exemplo/foto.jpg' }] });   // /foto <url> [legenda]
  else if (t.startsWith('/atendente')) { await env.atendente(t.slice(10).trim() || 'Oi!'); env.status = 'open'; }
  else if (t.startsWith('/nota')) { await env.nota(t.slice(5).trim()); env.status = 'pending'; }
  else if (t === '/campos') console.log(env.contato() ?? '(nenhum campo)');
  else {
    await env.cliente(t);
    // "agrupar mensagens" do Aguarda Resposta: no simulador, fecha o grupo na hora
    if (env.st().espera?.buffer?.length) await env.passar(301_000);
  }
  mostrar();
  rl.prompt();
}
