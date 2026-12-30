// Fluxo no formato da Leona (o JSON do get_flow: flow + nodes[] + connections[]).
// A plataforma usa o MESMO formato: migrar um fluxo da Leona = copiar o arquivo.
import fs from 'node:fs';

// blocos que este motor já executa (o resto passa adiante com nota pra equipe, ver motor.js)
export const SUPORTADOS = new Set(['start', 'message', 'wait_response', 'interactive_menu', 'menu', 'tags', 'manipulator', 'condition',
  'smart_interval', 'template', 'chat_controller', 'department', 'distributor', 'connection_flow', 'notification', 'ai', 'carousel']);

export function ehGrafo(json) {
  return Array.isArray(json?.nodes) && Array.isArray(json?.connections);
}

export function carregarGrafo(arquivo) {
  const json = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  const f = prepararGrafo(json);
  if (f.erros.length) throw new Error(`Fluxo ${arquivo} com erro:\n- ${f.erros.join('\n- ')}`);
  return f;
}

// tipo da saída, a partir de condition_type + condition_config da Leona
export function tipoSaida(c) {
  const cfg = c.condition_config ?? {};
  switch (c.condition_type) {
    case 'always':
      if (cfg.condition_result === 'success') return 'sucesso';
      if (cfg.condition_result === 'failure') return 'falha';
      if (cfg.output_id != null) return 'distribuir'; // saídas do Distribuidor
      if (cfg.output_key) return 'ia'; // saídas por intenção do bloco de IA (E3)
      if (cfg.response_type === 'client-response' || cfg.source_handle === 'client-response') return 'resposta';
      return 'sempre'; // inclui source_handle "output" (menu de link/ligação)
    case 'timeout_or_unknown': return 'tempo';
    case 'menu_option': return 'opcao';
    case 'menu_other': return 'outro';
    case 'menu_timeout': return 'tempoMenu';
    case 'response_contains': return 'contem';
    case 'response_equals': return 'igual';
    case 'template_button': return 'tplBotao';
    case 'template_other': return 'tplOutro';
    case 'template_timeout': return 'tplTempo';
    case 'template_delivery_failed': return 'tplFalha';
    default: return c.condition_type; // carousel_*, probability_distribution: etapas seguintes
  }
}

export function prepararGrafo(json) {
  const erros = [];
  const avisos = [];
  const nos = new Map();
  let inicio = null;

  for (const n of json.nodes ?? []) {
    const acoes = [...(n.actions ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((a) => ({ tipo: a.action_type, cfg: a.config ?? a.configuration ?? {} }));
    nos.set(String(n.id), { id: String(n.id), tipo: n.node_type, nome: n.name, acoes });
    if (n.node_type === 'start') inicio = String(n.id);
  }
  inicio ??= json.flow?.start_node?.id ? String(json.flow.start_node.id) : null;
  if (!inicio || !nos.has(inicio)) erros.push('fluxo sem bloco de início');

  const saidas = new Map();
  for (const c of json.connections ?? []) {
    const de = String(c.from_node_id);
    const para = String(c.to_node_id);
    if (!nos.has(de) || !nos.has(para)) { erros.push(`ligação ${c.id} aponta para bloco que não existe (${de} -> ${para})`); continue; }
    const s = { para, tipo: tipoSaida(c), cfg: c.condition_config ?? {} };
    if (!saidas.has(de)) saidas.set(de, []);
    saidas.get(de).push(s);
  }

  const faltando = new Map();
  for (const no of nos.values()) {
    if (!SUPORTADOS.has(no.tipo)) faltando.set(no.tipo, (faltando.get(no.tipo) ?? 0) + 1);
    if (no.tipo === 'interactive_menu' || no.tipo === 'menu') {
      const cfg = no.acoes.find((a) => a.tipo === 'send_interactive_menu' || a.tipo === 'send_option_list')?.cfg;
      if (!cfg) erros.push(`${no.id} (${no.nome}): menu sem ação de envio`);
      else if (['list', 'button'].includes(cfg.menuType ?? 'list') && !(cfg.options?.length)) erros.push(`${no.id}: menu sem opções`);
      else if ((cfg.options?.length ?? 0) > 10) avisos.push(`${no.id}: menu com ${cfg.options.length} opções, o WhatsApp oficial aceita 10 (as demais não aparecem)`);
    }
  }
  for (const [tipo, n] of faltando) avisos.push(`bloco "${tipo}" (${n}x) ainda não é executado: passa adiante com nota pra equipe`);

  return {
    nome: json.flow?.name ?? 'fluxo',
    id: json.flow?.id,
    inicio,
    nos,
    saidas,
    erros,
    avisos,
    saidasDe: (id) => saidas.get(id) ?? [],
  };
}
