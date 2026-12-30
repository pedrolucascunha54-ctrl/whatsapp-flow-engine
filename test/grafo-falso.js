// Peças falsas pra testar o motor de grafo sem Chatwoot nem Meta
import { Armazem } from '../src/armazem.js';
import { MotorGrafo, relogio } from '../src/grafo/motor.js';
import { prepararGrafo } from '../src/grafo/fluxo.js';
import { ajustarMenu } from '../src/grafo/canal.js';

export function canalFalso(saida) {
  return {
    nome: 'falso',
    texto: async (a, texto, o = {}) => saida.push({ tipo: 'texto', texto, citando: !!o.contexto }),
    midia: async (a, m) => saida.push({ tipo: 'midia', midia: m.tipo, url: m.url, voz: !!m.voz, legenda: m.legenda }),
    contato: async (a, c) => saida.push({ tipo: 'contato', ...c }),
    menu: async (a, m) => {
      if (m.tipo === 'url' || m.tipo === 'call') { saida.push({ tipo: 'link', texto: m.texto, url: m.url }); return []; }
      const r = ajustarMenu({ tipo: m.tipo, opcoes: m.opcoes });
      saida.push({ tipo: 'menu', texto: m.texto, formato: r.formato, rotulo: m.rotulo, opcoes: r.itens.map((i) => i.titulo) });
      return r.itens;
    },
    digitando: async () => saida.push({ tipo: 'digitando' }),
    reagir: async (a, emoji) => saida.push({ tipo: 'reacao', emoji }),
    template: async (a, t) => {
      if (t.nome === 'reprovado') throw new Error('Meta template: (#132001) template não existe');
      saida.push({ tipo: 'template', nome: t.nome, idioma: t.idioma, corpo: t.corpo.map((p) => p.texto), cabecalho: t.cabecalho, botoes: t.botoes.map((b) => b.payload), texto: t.texto });
    },
    notificar: async (a, n) => {
      if (n.telefone.endsWith('0000000')) throw new Error('Meta: número inválido');
      saida.push({ tipo: 'notificacao', telefone: n.telefone, texto: n.texto, template: n.template?.nome, corpo: n.template?.corpo.map((p) => p.texto) });
    },
  };
}

export function chatwootFalso(saida) {
  const etiquetas = {};
  return {
    etiquetas: async (c, v) => etiquetas[v] ?? [],
    definirEtiquetas: async (c, v, l) => { etiquetas[v] = l; saida.push({ tipo: 'etiquetas', etiquetas: l }); },
    nota: async (c, v, texto) => saida.push({ tipo: 'nota', texto }),
    status: async (c, v, s) => saida.push({ tipo: 'status', status: s }),
    atributosConversa: async (c, v, a) => saida.push({ tipo: 'atributos', atributos: a }),
    atribuirEquipe: async (c, v, equipe) => saida.push({ tipo: 'equipe', equipe }),
    equipes: async () => { throw new Error('Chatwoot GET /teams: 401'); }, // token do Agent Bot não lê equipes
  };
}

// fluxo pequeno: nos = [[id, tipo, acoes]], ligacoes = [[de, para, condition_type, condition_config]]
export function grafo(nos, ligacoes) {
  return prepararGrafo({
    flow: { id: 1, name: 'teste' },
    nodes: [{ id: 0, node_type: 'start', actions: [] }, ...nos.map(([id, tipo, acoes]) => ({
      id, node_type: tipo, name: tipo, actions: acoes.map(([action_type, config], order) => ({ action_type, config, order })),
    }))],
    connections: ligacoes.map(([de, para, condition_type = 'always', condition_config = {}], i) => ({ id: i, from_node_id: de, to_node_id: para, condition_type, condition_config })),
  });
}

export function montar(fluxo, { conta = {}, outros = {}, inicio = Date.UTC(2026, 10, 18, 14, 0), ia = null, semRobo = null, origem = null } = {}) {
  let agora = inicio;
  relogio.agora = () => agora;
  const saida = [];
  const db = new Armazem(null);
  const motor = new MotorGrafo({
    canal: canalFalso(saida), cw: chatwootFalso(saida), armazem: db,
    fluxos: { t: fluxo, ...outros }, contas: { 1: { fluxo: 't', outrosFluxos: Object.keys(outros), ...conta } }, log: () => {}, dormir: async () => {}, ia, semRobo, origem,
  });
  let id = 100;
  const env = {
    motor, saida, db,
    st: () => db.conversa('1:7'),
    contato: () => db.dados.contatos['1:55'],
    // só o que o cliente vê (sem "digitando")
    vistas: () => saida.filter((s) => !['digitando', 'atributos'].includes(s.tipo)),
    limpar: () => { saida.length = 0; },
    async cliente(texto, extra = {}) {
      await motor.evento({
        event: 'message_created', id: ++id, message_type: 'incoming', content: texto, source_id: `wamid.${id}`, account: { id: 1 },
        sender: { id: 55, name: 'Maria Souza', phone_number: '+5535999990000', type: 'contact' },
        conversation: { id: 7, status: env.status ?? 'pending', inbox_id: 1, contact_inbox: { source_id: '5535999990000' } }, ...extra,
      });
    },
    async atendente(texto) {
      await motor.evento({
        event: 'message_created', id: ++id, message_type: 'outgoing', content: texto, account: { id: 1 },
        sender: { id: 3, name: 'Atendente', type: 'user' }, conversation: { id: 7, status: 'open' },
      });
    },
    async nota(texto) {
      await motor.evento({ event: 'message_created', id: ++id, message_type: 'outgoing', private: true, content: texto, account: { id: 1 }, sender: { type: 'user' }, conversation: { id: 7 } });
    },
    async passar(ms) { agora += ms; await motor.tick(); },
    agora: () => agora,
    // webhook do Chatwoot avisando que a conversa foi resolvida
    async resolvida() {
      env.status = 'resolved';
      await motor.evento({ event: 'conversation_status_changed', id: 7, status: 'resolved', account: { id: 1 } });
    },
  };
  return env;
}
