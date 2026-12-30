// Números em que o robô NÃO faz nada (nem fluxo, nem IA, nem etiqueta de disparo): a conversa fica só com a equipe.
// dados/sem-robo.json { "<conta>": ["5511999990000", ...] } (só dígitos)
import fs from 'node:fs';
import path from 'node:path';

const digitos = (s) => String(s ?? '').replace(/\D/g, '');
// Brasil: o WhatsApp às vezes manda o número sem o 9 da frente; compara DDD + 8 últimos dígitos
export function chaveTelefone(tel) {
  const d = digitos(tel);
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) return `br${d.slice(2, 4)}${d.slice(-8)}`;
  if (d.length === 10 || d.length === 11) return `br${d.slice(0, 2)}${d.slice(-8)}`; // sem o 55
  return d;
}
// número escrito pelo cliente -> formato guardado (com 55 se for do Brasil sem DDI)
const normalizar = (tel) => { const d = digitos(tel); return d.length === 10 || d.length === 11 ? `55${d}` : d; };

export function criarSemRobo({ raiz, arquivo = 'dados/sem-robo.json', log = () => {} }) {
  const caminho = path.resolve(raiz, arquivo);
  let dados = {};
  try { dados = JSON.parse(fs.readFileSync(caminho, 'utf8')); } catch {}
  const gravar = () => { fs.mkdirSync(path.dirname(caminho), { recursive: true }); fs.writeFileSync(`${caminho}.tmp`, JSON.stringify(dados, null, 1)); fs.renameSync(`${caminho}.tmp`, caminho); };

  const listar = (conta) => [...(dados[String(conta)] ?? [])];
  function tem(conta, tel) {
    const l = dados[String(conta)];
    if (!l?.length || !digitos(tel)) return false;
    const k = chaveTelefone(tel);
    return l.some((x) => chaveTelefone(x) === k);
  }
  function adicionar(conta, tels) {
    const l = (dados[String(conta)] ??= []);
    const novos = [];
    for (const t of tels ?? []) {
      const n = normalizar(t);
      if (n.length < 8 || n.length > 15) throw new Error(`Número inválido: ${t}`);
      if (!l.some((x) => chaveTelefone(x) === chaveTelefone(n))) { l.push(n); novos.push(n); }
    }
    gravar();
    log(`[sem-robo] conta ${conta}: +${novos.length} (${l.length} no total)`);
    return { ok: true, adicionados: novos, lista: listar(conta) };
  }
  function remover(conta, tels) {
    const ks = new Set((tels ?? []).map(chaveTelefone));
    const antes = listar(conta).length;
    dados[String(conta)] = listar(conta).filter((x) => !ks.has(chaveTelefone(x)));
    gravar();
    log(`[sem-robo] conta ${conta}: -${antes - dados[String(conta)].length}`);
    return { ok: true, removidos: antes - dados[String(conta)].length, lista: listar(conta) };
  }
  return { tem, listar, adicionar, remover };
}
