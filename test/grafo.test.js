// Testes do motor de grafo (formato Leona) — plataforma E1
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { grafo, montar } from './grafo-falso.js';
import { avaliar } from '../src/grafo/condicao.js';
import { ajustarMenu, comNove } from '../src/grafo/canal.js';
import { carregarGrafo } from '../src/grafo/fluxo.js';
import { telefoneCompleto, paramMeta, lerDataLocal, proximaJanela } from '../src/grafo/motor.js';

const MIN = 60_000;
const textos = (env) => env.vistas().filter((s) => s.tipo === 'texto').map((s) => s.texto);
const EXEMPLO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../examples/atendimento.json');

// ---------- Mensagem ----------

test('mensagem: textos em ordem, pausa, digitando e variáveis do contato', async () => {
  const env = montar(grafo([
    [1, 'message', [
      ['send_message', { message_text: 'Oi {first_name}! Seu número é {phone_number}', typing_delay_seconds: 3 }],
      ['delay_between_messages', { delay_seconds: 2, delay_min_seconds: 1, delay_max_seconds: 3, message_text: 'Depois da pausa' }],
      ['send_multi_media', { media_type: 'audio', media_source: 'file', audio_forward: true, media_file_info: { url: 'https://cdn/x.mp3' } }],
      ['send_contact', { contact_name: 'Marina', contact_phone: '5527999999999' }],
    ]],
  ], [[0, 1]]));
  await env.cliente('oi');
  assert.deepEqual(textos(env), ['Oi Maria! Seu número é 5535999990000', 'Depois da pausa']);
  const midia = env.vistas().find((s) => s.tipo === 'midia');
  assert.equal(midia.midia, 'audio');
  assert.equal(midia.voz, true);
  assert.equal(env.vistas().at(-1).tipo, 'contato');
  assert.ok(env.saida.some((s) => s.tipo === 'digitando'));
  assert.equal(env.st().modo, 'fim');
});

test('fluxo terminou: nova mensagem vai pra equipe; depois de 24h recomeça', async () => {
  const env = montar(grafo([[1, 'message', [['send_message', { message_text: 'Olá' }]]]], [[0, 1]]));
  await env.cliente('oi');
  env.limpar();
  await env.cliente('mais uma coisa');
  assert.deepEqual(textos(env), []);
  assert.deepEqual(env.saida.find((s) => s.tipo === 'status'), { tipo: 'status', status: 'open' });
  env.limpar();
  env.status = 'pending';
  await env.passar(25 * 60 * MIN);
  await env.cliente('voltei');
  assert.deepEqual(textos(env), ['Olá']);
});

// ---------- Aguarda Resposta ----------

const fluxoEspera = (cfgEspera = {}) => grafo([
  [1, 'wait_response', [
    ['send_message', { message: 'Como você se chama?' }],
    ['wait_for_response', { timeout_value: 30, timeout_unit: 'minutes', ...cfgEspera }],
    ['save_user_data', { field_name: 'first_name', save_empty: true }],
    ['save_user_data', { field_name: 'g_nome', save_empty: true }],
  ]],
  [2, 'message', [['send_message', { message_text: 'Prazer, {first_name}! ({g_nome})' }]]],
  [3, 'message', [['send_message', { message_text: 'Ainda está aí?' }]]],
], [[0, 1], [1, 2, 'always', { response_type: 'client-response', source_handle: 'client-response' }], [1, 3, 'timeout_or_unknown', { response_type: 'timeout' }]]);

test('aguarda resposta: salva nos campos e segue pela saída de resposta', async () => {
  const env = montar(fluxoEspera());
  await env.cliente('oi');
  assert.deepEqual(textos(env), ['Como você se chama?']);
  await env.cliente('Joana');
  assert.equal(textos(env).at(-1), 'Prazer, Joana! (Joana)');
  assert.equal(env.contato().campos.g_nome, 'Joana');
  assert.ok(env.saida.some((s) => s.tipo === 'atributos' && s.atributos.first_name === 'Joana'));
});

test('aguarda resposta: tempo esgotado segue pela saída de tempo', async () => {
  const env = montar(fluxoEspera());
  await env.cliente('oi');
  await env.passar(29 * MIN);
  assert.equal(textos(env).length, 1);
  await env.passar(2 * MIN);
  assert.equal(textos(env).at(-1), 'Ainda está aí?');
  env.limpar();
  await env.cliente('Joana'); // resposta atrasada não cai no bloco antigo
  assert.ok(!textos(env).includes('Prazer, Joana! (Joana)'));
});

test('aguarda resposta: agrupa mensagens seguidas (buffer)', async () => {
  const env = montar(fluxoEspera({ buffer_enabled: true, buffer_value: 12 }));
  await env.cliente('oi');
  await env.cliente('Joana');
  await env.passar(5000);
  await env.cliente('da Silva');
  await env.passar(11000);
  assert.equal(textos(env).length, 1); // ainda juntando
  await env.passar(2000);
  assert.equal(env.contato().campos.g_nome, 'Joana\nda Silva');
});

test('aguarda resposta: reação e responder citando', async () => {
  const env = montar(fluxoEspera({ react_to_lead_check_enabled: true, react_to_lead_reaction_emoji: '💚', reply_to_lead_enabled: true, reply_to_lead_next_messages_count: 1 }));
  await env.cliente('oi');
  await env.cliente('Joana');
  assert.deepEqual(env.vistas().find((s) => s.tipo === 'reacao'), { tipo: 'reacao', emoji: '💚' });
  assert.equal(env.vistas().at(-1).citando, true);
});

test('aguarda resposta: foto vira campo com tipo imagem (condição "type")', async () => {
  const env = montar(grafo([
    [1, 'wait_response', [['wait_for_response', { wait_indefinitely: true }], ['save_user_data', { field_name: 'comprovante' }]]],
    [2, 'condition', [['evaluate_condition', { ruleType: 'any', conditions: [
      { category: 'custom_field', fieldName: 'comprovante', fieldOperator: 'type', fieldValue: 'image' },
      { category: 'custom_field', fieldName: 'comprovante', fieldOperator: 'type', fieldValue: 'document' }] }]]],
    [3, 'message', [['send_message', { message_text: 'Recebi o comprovante' }]]],
    [4, 'message', [['send_message', { message_text: 'Manda a foto do comprovante' }]]],
  ], [[0, 1], [1, 2, 'always', { response_type: 'client-response' }], [2, 3, 'always', { condition_result: 'success' }], [2, 4, 'always', { condition_result: 'failure' }]]));
  await env.cliente('oi');
  await env.cliente('', { attachments: [{ file_type: 'image', data_url: 'https://cw/foto.jpg' }] });
  assert.deepEqual(textos(env), ['Recebi o comprovante']);
  assert.equal(env.contato().campos.comprovante, 'https://cw/foto.jpg');
});

// ---------- Menu ----------

const opcoes = [
  { id: 'a', title: '🌿 Quero fazer uma consulta', description: '' },
  { id: 'b', title: '💊 Quero conhecer os produtos novos', description: '' },
  { id: 'c', title: 'Livros' },
];
const fluxoMenu = (extra = {}, ligExtra = []) => grafo([
  [1, 'interactive_menu', [
    ['send_interactive_menu', { menuType: 'list', message: 'Oi {first_name}, o que você precisa?', buttonLabel: 'Ver opções', options: opcoes, timeout_value: 1, timeout_unit: 'hours', ...extra }],
    ['save_user_data', { field_name: 'interesse' }],
  ]],
  [2, 'message', [['send_message', { message_text: 'consulta' }]]],
  [3, 'message', [['send_message', { message_text: 'produtos novos' }]]],
  [4, 'message', [['send_message', { message_text: 'livros' }]]],
  [5, 'message', [['send_message', { message_text: 'outra: {interesse}' }]]],
  [6, 'message', [['send_message', { message_text: 'sumiu' }]]],
], [[0, 1],
  [1, 2, 'menu_option', { option_id: 'a', option_index: 0 }], [1, 3, 'menu_option', { option_id: 'b', option_index: 1 }], [1, 4, 'menu_option', { option_id: 'c', option_index: 2 }],
  ...ligExtra]);

test('menu: títulos longos cortados pra caber no WhatsApp oficial e escolha pelo título', async () => {
  const env = montar(fluxoMenu());
  await env.cliente('oi');
  const menu = env.vistas().find((s) => s.tipo === 'menu');
  assert.equal(menu.texto, 'Oi Maria, o que você precisa?');
  assert.equal(menu.rotulo, 'Ver opções');
  assert.ok(menu.opcoes.every((t) => [...t].length <= 24), menu.opcoes.join(' | '));
  await env.cliente(menu.opcoes[1]); // o WhatsApp devolve o título cortado
  assert.equal(textos(env).at(-1), 'produtos novos');
  assert.equal(env.contato().campos.interesse, '💊 Quero conhecer os produtos novos');
});

test('menu: aceita número e texto sem emoji/acento', async () => {
  const env = montar(fluxoMenu());
  await env.cliente('oi');
  await env.cliente('3');
  assert.equal(textos(env).at(-1), 'livros');
  const env2 = montar(fluxoMenu());
  await env2.cliente('oi');
  await env2.cliente('quero fazer uma consulta');
  assert.equal(textos(env2).at(-1), 'consulta');
});

test('menu: outra resposta e tempo esgotado', async () => {
  const lig = [[1, 5, 'menu_other', { source_handle: 'menu-other' }], [1, 6, 'menu_timeout', { source_handle: 'timeout' }]];
  const env = montar(fluxoMenu({}, lig));
  await env.cliente('oi');
  await env.cliente('quanto custa?');
  assert.equal(textos(env).at(-1), 'outra: quanto custa?');
  const env2 = montar(fluxoMenu({}, lig));
  await env2.cliente('oi');
  await env2.passar(61 * MIN);
  assert.equal(textos(env2).at(-1), 'sumiu');
});

test('menu: sem saída "outra resposta" manda o menu de novo uma vez', async () => {
  const env = montar(fluxoMenu());
  await env.cliente('oi');
  await env.cliente('hein?');
  await env.cliente('hein??');
  assert.equal(env.vistas().filter((s) => s.tipo === 'menu').length, 2);
  await env.cliente('Livros');
  assert.equal(textos(env).at(-1), 'livros');
});

test('menu de botões: até 3 opções curtas viram botão; menu de link segue direto', async () => {
  const env = montar(grafo([
    [1, 'interactive_menu', [['send_interactive_menu', { menuType: 'button', message: 'Confirma?', options: [{ id: 's', title: 'Sim' }, { id: 'n', title: 'Não' }] }]]],
    [2, 'interactive_menu', [['send_interactive_menu', { menuType: 'url', message: 'Veja o site', url: 'https://site.com', buttonText: 'Abrir site' }]]],
    [3, 'message', [['send_message', { message_text: 'fim' }]]],
  ], [[0, 1], [1, 2, 'menu_option', { option_id: 's', option_index: 0 }], [2, 3, 'always', { source_handle: 'output' }]]));
  await env.cliente('oi');
  assert.equal(env.vistas()[0].formato, 'button');
  await env.cliente('Sim');
  assert.deepEqual(env.vistas().slice(1).map((s) => s.tipo), ['link', 'texto']);
});

test('menu legado: resposta igual / contém / desconhecida', async () => {
  const f = () => grafo([
    [1, 'menu', [['send_option_list', { menuType: 'list', title: 'Opções', message: 'Escolha', options: [{ id: 'x', title: 'Vendas' }, { id: 'y', title: 'Suporte' }] }]]],
    [2, 'message', [['send_message', { message_text: 'vendas' }]]],
    [3, 'message', [['send_message', { message_text: 'suporte' }]]],
    [4, 'message', [['send_message', { message_text: 'não entendi' }]]],
  ], [[0, 1], [1, 2, 'response_equals', { value: 'Vendas' }], [1, 3, 'response_contains', { value: 'suporte' }], [1, 4, 'timeout_or_unknown', {}]]);
  let env = montar(f()); await env.cliente('oi'); await env.cliente('1');
  assert.equal(textos(env).at(-1), 'vendas');
  env = montar(f()); await env.cliente('oi'); await env.cliente('preciso de suporte técnico');
  assert.equal(textos(env).at(-1), 'suporte');
  env = montar(f()); await env.cliente('oi'); await env.cliente('banana');
  assert.equal(textos(env).at(-1), 'não entendi');
});

// ---------- Etiquetas, manipulador, condicional ----------

test('etiquetas: adiciona várias e remove', async () => {
  const env = montar(grafo([
    [1, 'tags', [['add_tags', { tags: ['NOVO LEAD', 'consulta'], action: 'add' }]]],
    [2, 'tags', [['remove_tags', { tags: ['novo lead'], action: 'remove' }]]],
  ], [[0, 1], [1, 2]]));
  await env.cliente('oi');
  const e = env.saida.filter((s) => s.tipo === 'etiquetas').map((s) => s.etiquetas);
  assert.deepEqual(e, [['NOVO LEAD', 'consulta'], ['consulta']]);
  assert.deepEqual(env.contato().etiquetas, ['consulta']);
});

test('manipulador: definir texto, número e contas (vírgula decimal)', async () => {
  const m = (campo, operation, value, value_type = 'number') => ['manipulator', [['set_contact_custom_field', { field_name: campo, operation, value, value_type }]]];
  const env = montar(grafo([
    [1, ...m('pedido', 'set_value', 'Kit {first_name}', 'text')],
    [2, ...m('total', 'set_value', '19,90')],
    [3, ...m('total', 'add', '10')],
    [4, ...m('total', 'multiply', '2')],
    [5, ...m('visitas', 'add', '1')],
    [6, 'message', [['send_message', { message_text: '{pedido}: {total} ({visitas})' }]]],
  ], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6]]));
  await env.cliente('oi');
  assert.deepEqual(textos(env), ['Kit Maria: 59.8 (1)']);
});

test('condicional: etiqueta, dia, hora, data, janela, atendimento, campos e "qualquer"', () => {
  // 18/11/2026 11:00 em São Paulo = quarta-feira
  const amb = {
    agora: Date.UTC(2026, 10, 18, 14, 0), fuso: 'America/Sao_Paulo', etiquetas: ['VIP'], janelaAberta: true,
    atendimento: 'in_progress', atendente: 3,
    campo: (n) => ({ valor: { valor: '19,90', nome: 'Maria', vazio: '' }[n] ?? '', tipo: 'text' }),
    sistema: (n) => ({ Nome: 'Maria Souza', 'Número': '5535', Email: '' }[n] ?? ''),
    global: (n) => (n === 'lote' ? '80' : ''), resolver: (s) => s,
  };
  const ok = (c, rt = 'all') => avaliar({ ruleType: rt, conditions: Array.isArray(c) ? c : [c] }, amb);
  assert.equal(ok({ category: 'system', systemSubtype: 'tag', tagName: 'vip', systemOperator: 'equal' }), true);
  assert.equal(ok({ category: 'system', systemSubtype: 'tag', tagName: 'vip', systemOperator: 'different' }), false);
  assert.equal(ok({ category: 'system', systemSubtype: 'weekday', weekday: 'wednesday', systemOperator: 'equal' }), true);
  assert.equal(ok({ category: 'system', systemSubtype: 'time', time: '07', timeMinute: '30', systemOperator: 'after' }), true);
  assert.equal(ok({ category: 'system', systemSubtype: 'time', time: '11', timeMinute: '00', systemOperator: 'equal' }), true);
  assert.equal(ok({ category: 'system', systemSubtype: 'time', time: '16', timeMinute: '29', systemOperator: 'after' }), false);
  assert.equal(ok({ category: 'system', systemSubtype: 'date', date: '2026-10-15', systemOperator: 'after' }), true);
  assert.equal(ok({ category: 'system', systemSubtype: 'date', date: '2026-11-18', systemOperator: 'equal' }), true);
  assert.equal(ok({ category: 'system', systemSubtype: 'message_window', systemOperator: 'open' }), true);
  assert.equal(ok({ category: 'attendance', attendanceStatus: 'in_progress' }), true);
  assert.equal(ok({ category: 'attendant', user_ids: [3] }), true);
  assert.equal(ok({ category: 'custom_field', fieldName: 'valor', fieldOperator: 'greater_than', fieldValue: '19.5' }), true);
  assert.equal(ok({ category: 'custom_field', fieldName: 'valor', fieldOperator: 'numeric_equal', fieldValue: '19.9' }), true);
  assert.equal(ok({ category: 'custom_field', fieldName: 'nome', fieldOperator: 'contains', fieldValue: 'MAR' }), true);
  assert.equal(ok({ category: 'custom_field', fieldName: 'vazio', fieldOperator: 'has_value' }), false);
  assert.equal(ok({ category: 'field', fieldName: 'Nome', fieldOperator: 'starts_with', fieldValue: 'maria' }), true);
  assert.equal(ok({ category: 'global_variable', fieldName: 'lote', fieldOperator: 'equal', fieldValue: '80' }), true);
  assert.equal(ok([{ category: 'attendance', attendanceStatus: 'resolved' }, { category: 'system', systemSubtype: 'tag', tagName: 'VIP' }], 'any'), true);
  assert.equal(ok([{ category: 'attendance', attendanceStatus: 'resolved' }, { category: 'system', systemSubtype: 'tag', tagName: 'VIP' }], 'all'), false);
});

// ---------- atendente, comandos, blocos futuros ----------

test('atendente respondeu: robô para; nota #robo recomeça', async () => {
  const env = montar(fluxoEspera());
  await env.cliente('oi');
  await env.atendente('Oi, sou a Marina');
  env.status = 'open';
  env.limpar();
  await env.cliente('Joana');
  assert.deepEqual(textos(env), []);
  await env.nota('#robo');
  assert.deepEqual(textos(env), ['Como você se chama?']);
});

test('bloco ainda não suportado: nota pra equipe e segue; se ramifica, para com a equipe', async () => {
  const env = montar(grafo([
    [1, 'pixel', [['send_pixel_event', {}]]],
    [2, 'ai', [['ai_call', {}]]],
    [3, 'message', [['send_message', { message_text: 'a' }]]],
    [4, 'message', [['send_message', { message_text: 'b' }]]],
  ], [[0, 1], [1, 2], [2, 3, 'always', { output_key: 'x' }], [2, 4, 'always', { output_key: 'y' }]]));
  await env.cliente('oi');
  const notas = env.saida.filter((s) => s.tipo === 'nota').map((s) => s.texto);
  assert.equal(notas.length, 2);
  assert.match(notas[0], /Pixel.*seguiu/);
  assert.match(notas[1], /IA.*parou/); // IA tem várias saídas por intenção: não dá pra adivinhar
  assert.deepEqual(textos(env), []);
  assert.equal(env.st().modo, 'humano');
  assert.ok(env.saida.some((s) => s.tipo === 'status' && s.status === 'open'));
});

test('ajustarMenu: corta, descreve e não repete títulos', () => {
  const { formato, itens } = ajustarMenu({ tipo: 'button', opcoes: [
    { id: 1, title: 'Quero conhecer os produtos novos da Marina' }, { id: 2, title: 'Quero conhecer os produtos novos da Carina' },
  ] });
  assert.equal(formato, 'list'); // título longo não cabe em botão
  assert.ok(itens.every((i) => [...i.titulo].length <= 24));
  assert.notEqual(itens[0].titulo, itens[1].titulo);
  assert.equal(itens[0].descricao, 'Quero conhecer os produtos novos da Marina');
});


test('comNove: celular BR sem o 9 ganha o 9; fixo e estrangeiro ficam iguais', () => {
  assert.equal(comNove('553599991234'), '5535999991234');
  assert.equal(comNove('+55 35 99999-1234'), '5535999991234');
  assert.equal(comNove('553532221234'), '553532221234'); // fixo começa com 2-5
  assert.equal(comNove('15550100123'), '15550100123');
});

// =================== E2: tempo e roteamento ===================

const H = 60 * MIN;
const msg = (id, t) => [id, 'message', [['send_message', { message_text: t }]]];
const notas = (env) => env.saida.filter((s) => s.tipo === 'nota').map((s) => s.texto);

// ---------- Intervalo inteligente ----------

test('intervalo por tempo: pausa, ignora mensagem no meio e segue na hora', async () => {
  const env = montar(grafo([
    msg(1, 'antes'),
    [2, 'smart_interval', [['smart_interval', { schedule_type: 'time', interval_value: 2, interval_unit: 'hours' }]]],
    msg(3, 'depois'),
  ], [[0, 1], [1, 2], [2, 3]]));
  await env.cliente('oi');
  assert.deepEqual(textos(env), ['antes']);
  assert.equal(env.st().espera.tipo, 'intervalo');
  await env.cliente('alô?');
  await env.passar(H);
  assert.deepEqual(textos(env), ['antes']);
  await env.passar(H + 1000);
  assert.deepEqual(textos(env), ['antes', 'depois']);
  assert.equal(env.st().modo, 'fim');
});

test('intervalo por data (hora da conta) e data passada segue direto', async () => {
  // início do teste = 18/11/2026 11:00 em São Paulo
  const fluxo = (data) => grafo([
    [1, 'smart_interval', [['smart_interval', { schedule_type: 'date', scheduled_date: data }]]], msg(2, 'chegou a hora'),
  ], [[0, 1], [1, 2]]);
  const env = montar(fluxo('2026-11-18 15:00'));
  await env.cliente('oi');
  await env.passar(4 * H - MIN);
  assert.deepEqual(textos(env), []);
  await env.passar(2 * MIN);
  assert.deepEqual(textos(env), ['chegou a hora']);

  const env2 = montar(fluxo('2026-11-01T10:00'));
  await env2.cliente('oi');
  assert.deepEqual(textos(env2), ['chegou a hora']);
});

test('intervalo semanal: espera a próxima janela ligada; dentro da janela segue', async () => {
  const qua = Date.UTC(2026, 10, 18, 14, 0); // quarta 11:00 SP
  const fuso = 'America/Sao_Paulo';
  assert.equal(proximaJanela({ wednesday: { enabled: true, start_time: '13:00', end_time: '18:00' } }, qua, fuso), Date.UTC(2026, 10, 18, 16, 0));
  assert.equal(proximaJanela({ wednesday: { enabled: true, start_time: '08:00', end_time: '18:00' } }, qua, fuso), qua);
  assert.equal(proximaJanela({ monday: { enabled: true, start_time: '09:00', end_time: '12:00' } }, qua, fuso), Date.UTC(2026, 10, 23, 12, 0));
  assert.equal(proximaJanela({ monday: { enabled: false } }, qua, fuso), null);

  const env = montar(grafo([
    [1, 'smart_interval', [['smart_interval', { schedule_type: 'weekly', weekly_schedule: { wednesday: { enabled: true, start_time: '13:00', end_time: '18:00' } } }]]],
    msg(2, 'horário comercial'),
  ], [[0, 1], [1, 2]]));
  await env.cliente('oi');
  await env.passar(2 * H - MIN);
  assert.deepEqual(textos(env), []);
  await env.passar(2 * MIN);
  assert.deepEqual(textos(env), ['horário comercial']);
});

test('lerDataLocal: formatos aceitos', () => {
  const f = 'America/Sao_Paulo';
  assert.equal(lerDataLocal('2026-11-20 15:00', f), Date.UTC(2026, 10, 20, 18, 0));
  assert.equal(lerDataLocal('20/11/2026 15:00', f), Date.UTC(2026, 10, 20, 18, 0));
  assert.equal(lerDataLocal('2026-11-20T15:00:00Z', f), Date.UTC(2026, 10, 20, 15, 0));
  assert.ok(Number.isNaN(lerDataLocal('amanhã', f)));
});

// ---------- Template ----------

const TEMPLATES = { 7: { nome: 'maquina_pronta', idioma: 'pt_BR', botoes: ['Vou buscar', 'Preciso de prazo'], texto: 'Olá {{1}}, sua máquina está pronta. Contato: {{2}}' } };
const fluxoTemplate = (cfgExtra = {}, ligacoes = null) => grafo([
  [1, 'template', [['send_template', {
    whatsapp_template_id: 7, timeout_value: 2, timeout_unit: 'hours', button_payloads: { 0: 'buscar', 1: 'prazo' },
    variable_mappings: [{ placeholder: '2', leona_variable: '{phone_number}' }, { placeholder: '1', leona_variable: '{first_name}' }], ...cfgExtra,
  }]]],
  msg(2, 'Te esperamos!'), msg(3, 'Quantos dias?'), msg(4, 'Não entendi'), msg(5, 'Sem resposta'), msg(6, 'Template falhou'), msg(7, 'Seguiu direto'),
], ligacoes ?? [[0, 1], [1, 2, 'template_button', { button_id: 'buscar' }], [1, 3, 'template_button', { button_id: 'prazo' }],
  [1, 4, 'template_other', {}], [1, 5, 'template_timeout', {}], [1, 6, 'template_delivery_failed', {}]]);

test('template: variáveis na ordem, botões com payload e clique no botão', async () => {
  const env = montar(fluxoTemplate(), { conta: { templates: TEMPLATES } });
  await env.cliente('oi');
  const t = env.vistas().find((s) => s.tipo === 'template');
  assert.equal(t.nome, 'maquina_pronta');
  assert.deepEqual(t.corpo, ['Maria', '5535999990000']);
  assert.deepEqual(t.botoes, ['buscar', 'prazo']);
  assert.equal(t.texto, 'Olá Maria, sua máquina está pronta. Contato: 5535999990000');
  assert.equal(env.st().espera.tipo, 'template');
  await env.cliente('Preciso de prazo');
  assert.deepEqual(textos(env), ['Quantos dias?']);
});

test('template: outra resposta, tempo esgotado e saída padrão sem gatilho', async () => {
  const env = montar(fluxoTemplate(), { conta: { templates: TEMPLATES } });
  await env.cliente('oi');
  await env.cliente('quanto ficou?');
  assert.deepEqual(textos(env), ['Não entendi']);

  const env2 = montar(fluxoTemplate(), { conta: { templates: TEMPLATES } });
  await env2.cliente('oi');
  await env2.passar(2 * H + 1000);
  assert.deepEqual(textos(env2), ['Sem resposta']);

  const env3 = montar(fluxoTemplate({}, [[0, 1], [1, 7]]), { conta: { templates: TEMPLATES } });
  await env3.cliente('oi');
  assert.deepEqual(textos(env3), ['Seguiu direto']);
});

test('template: falha de envio, template não cadastrado e variável sem valor vão pra saída de falha', async () => {
  const reprovado = { 7: { ...TEMPLATES[7], nome: 'reprovado' } };
  for (const [conta, cfg] of [[{ templates: reprovado }, {}], [{}, {}], [{ templates: TEMPLATES }, { variable_mappings: [{ placeholder: '1', leona_variable: '{first_name}' }] }]]) {
    const env = montar(fluxoTemplate(cfg), { conta });
    await env.cliente('oi');
    assert.deepEqual(textos(env), ['Template falhou']);
    assert.match(notas(env)[0], /template não saiu/);
  }
});

test('template sem gatilho de resposta não fica esperando; resposta sem caminho vai pra equipe', async () => {
  const env = montar(fluxoTemplate({}, [[0, 1], [1, 2, 'template_button', { button_id: 'buscar' }]]), { conta: { templates: TEMPLATES } });
  await env.cliente('oi');
  await env.cliente('hein?');
  assert.deepEqual(textos(env), []);
  assert.equal(env.st().modo, 'fim');
  assert.ok(env.saida.some((s) => s.tipo === 'status' && s.status === 'open'));
});

test('paramMeta: sem quebra de linha e nunca vazio', () => {
  assert.equal(paramMeta('linha 1\n\nlinha 2'), 'linha 1 · linha 2');
  assert.equal(paramMeta(''), '-');
});

// ---------- Controle de atendimento ----------

test('controle de atendimento: Atendimento abre e o fluxo segue', async () => {
  const env = montar(grafo([[1, 'chat_controller', [['change_chat_status', { chat_status: 'Atendimento' }]]], msg(2, 'Já te chamo')], [[0, 1], [1, 2]]));
  await env.cliente('oi');
  assert.deepEqual(env.vistas().map((s) => s.tipo), ['status', 'texto']);
  assert.equal(env.saida.find((s) => s.tipo === 'status').status, 'open');
  assert.equal(env.st().status, 'open');
});

test('controle de atendimento: robô resolve e o fluxo continua; atendente resolvendo encerra', async () => {
  const fluxo = grafo([
    [1, 'chat_controller', [['change_chat_status', { chat_status: 'Resolvidos' }]]],
    [2, 'wait_response', [['send_message', { message: 'Quer avaliar?' }], ['wait_for_response', { wait_indefinitely: true }]]],
    msg(3, 'Obrigado!'),
  ], [[0, 1], [1, 2], [2, 3, 'always', { response_type: 'client-response' }]]);
  const env = montar(fluxo);
  await env.cliente('oi');
  assert.equal(env.saida.find((s) => s.tipo === 'status').status, 'resolved');
  await env.resolvida(); // o webhook do Chatwoot que o próprio robô causou
  assert.equal(env.st().espera?.tipo, 'resposta');
  await env.cliente('sim');
  assert.deepEqual(textos(env), ['Quer avaliar?', 'Obrigado!']);

  const env2 = montar(fluxo);
  await env2.cliente('oi');
  await env2.resolvida();
  await env2.resolvida(); // agora quem resolveu foi a equipe
  assert.equal(env2.st().espera, null);
});

// ---------- Departamento ----------

test('departamento: equipe pelo id da Leona, pelo nome, e nota quando não está ligado', async () => {
  const fluxo = grafo([
    [1, 'department', [['set_department', { department_id: 1413, department_name: 'Ordens de Serviço' }]]],
    [2, 'department', [['set_department', { department_id: 1415, department_name: 'Financeiro/NFe' }]]],
    [3, 'department', [['set_department', { department_id: 1416, department_name: 'Dep. Técnico' }]]],
    msg(4, 'ok'),
  ], [[0, 1], [1, 2], [2, 3], [3, 4]]);
  const env = montar(fluxo, { conta: { departamentos: { 1413: 4, 'financeiro/nfe': 6 } } });
  await env.cliente('oi');
  assert.deepEqual(env.saida.filter((s) => s.tipo === 'equipe').map((s) => s.equipe), [4, 6]);
  assert.match(notas(env)[0], /Dep\. Técnico.*não ligada/);
  assert.deepEqual(textos(env), ['ok']);
  assert.equal(env.st().departamento, 'Dep. Técnico');
});

// ---------- Distribuidor ----------

test('distribuidor: rodízio entre as saídas, contando entre conversas', async () => {
  const env = montar(grafo([
    [1, 'distributor', [['distribute_contacts', { outputs: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }]]],
    msg(2, 'A'), msg(3, 'B'), msg(4, 'C'),
  ], [[0, 1], [1, 2, 'always', { output_id: 'a' }], [1, 3, 'always', { output_id: 'b' }], [1, 4, 'always', { output_id: 'c' }]]));
  await env.cliente('oi');
  for (let i = 0; i < 3; i++) await env.nota('#robo');
  assert.deepEqual(textos(env), ['A', 'B', 'C', 'A']);
});

// ---------- Conexão de fluxo ----------

test('conexão de fluxo: começa o outro fluxo da conta e as respostas vão pra ele', async () => {
  const segundo = grafo([
    [1, 'wait_response', [['send_message', { message: 'Fluxo 2: seu nome?' }], ['wait_for_response', { wait_indefinitely: true }]]],
    msg(2, 'Fim do 2'),
  ], [[0, 1], [1, 2, 'always', { response_type: 'client-response' }]]);
  segundo.id = 900;
  const principal = grafo([msg(1, 'Principal'), [2, 'connection_flow', [['execute_flow', { target_flow_id: 900 }]]]], [[0, 1], [1, 2]]);
  const env = montar(principal, { outros: { avaliacao: segundo } });
  await env.cliente('oi');
  assert.equal(env.st().fluxoAtual, 'avaliacao');
  await env.cliente('Ana');
  assert.deepEqual(textos(env), ['Principal', 'Fluxo 2: seu nome?', 'Fim do 2']);
  // recomeçou do zero: volta pro fluxo principal
  await env.nota('#robo');
  assert.equal(textos(env).at(-2), 'Principal');
});

test('conexão de fluxo: fluxo de fora da conta não roda (isolamento entre empresas)', async () => {
  const outro = grafo([msg(1, 'de outra empresa')], [[0, 1]]);
  outro.id = 900;
  const principal = grafo([[1, 'connection_flow', [['execute_flow', { target_flow_id: 900 }]]]], [[0, 1]]);
  const env = montar(principal, { outros: { alheio: outro }, conta: { outrosFluxos: [] } });
  await env.cliente('oi');
  assert.deepEqual(textos(env), []);
  assert.match(notas(env)[0], /não está ligado nesta conta/);
  assert.equal(env.st().modo, 'fim');
});

// ---------- Notificação ----------

test('notificação: vários números, DDI 55, variáveis e nota com o resultado', async () => {
  const cfg = (phone) => ({ name: 'COMPROVANTE', phone, message: '💰 Comprovante\n👤 {first_name}\n📞 {phone_number}' });
  const env = montar(grafo([
    [1, 'notification', [['send_notification', cfg('35999991234')], ['send_notification', cfg('+1 555 010 0123')], ['send_notification', cfg('35910000000')]]],
    msg(2, 'Recebido!'),
  ], [[0, 1], [1, 2]]));
  await env.cliente('oi');
  const n = env.saida.filter((s) => s.tipo === 'notificacao');
  assert.deepEqual(n.map((x) => x.telefone), ['5535999991234', '15550100123']);
  assert.equal(n[0].texto, '💰 Comprovante\n👤 Maria\n📞 5535999990000');
  assert.match(notas(env)[0], /COMPROVANTE[\s\S]*✅ 5535999991234[\s\S]*❌ 5535910000000/);
  assert.deepEqual(textos(env), ['Recebido!']);
});

test('notificação por template (chega mesmo fora das 24h)', async () => {
  const env = montar(grafo([[1, 'notification', [['send_notification', { name: 'Grupo', phone: '35999991234', message: 'Linha 1\nLinha 2' }]]]], [[0, 1]]),
    { conta: { notificacao: { template: 'aviso_equipe', idioma: 'pt_BR' } } });
  await env.cliente('oi');
  const n = env.saida.find((s) => s.tipo === 'notificacao');
  assert.equal(n.template, 'aviso_equipe');
  assert.deepEqual(n.corpo, ['Grupo', 'Linha 1 · Linha 2']);
});

test('telefoneCompleto', () => {
  assert.equal(telefoneCompleto('35999991234'), '5535999991234');
  assert.equal(telefoneCompleto('(35) 99999-1234', '55'), '5535999991234');
  assert.equal(telefoneCompleto('5535999991234'), '5535999991234');
  assert.equal(telefoneCompleto('+15550100123'), '15550100123');
  assert.equal(telefoneCompleto(''), '');
});


test('controle de atendimento: "Aguardando" no fim do fluxo põe na fila da equipe (open), no meio fica com o robô', async () => {
  const env = montar(grafo([msg(1, 'Já passei pra equipe'), [2, 'chat_controller', [['change_chat_status', { chat_status: 'Aguardando' }]]]], [[0, 1], [1, 2]]));
  await env.cliente('oi');
  assert.equal(env.saida.find((s) => s.tipo === 'status')?.status, 'open');

  const env2 = montar(grafo([[1, 'chat_controller', [['change_chat_status', { chat_status: 'Aguardando' }]]], msg(2, 'segue')], [[0, 1], [1, 2]]));
  await env2.cliente('oi');
  assert.equal(env2.saida.find((s) => s.tipo === 'status'), undefined); // já estava pending
  assert.deepEqual(textos(env2), ['segue']);
});

test('disparo manual: etiqueta na conversa roda o fluxo ligado a ela e sai da conversa', async () => {
  const principal = grafo([[1, 'message', [['send_message', { message_text: 'Bem-vindo!' }]]]], [[0, 1]]);
  const manual = grafo([
    [1, 'message', [['send_message', { message_text: 'Seu pedido foi enviado!' }]]],
    [2, 'wait_response', [['wait_for_response', { wait_indefinitely: true }]]],
    [3, 'message', [['send_message', { message_text: 'Obrigada pela resposta!' }]]],
  ], [[0, 1], [1, 2], [2, 3, 'always', { response_type: 'client-response', source_handle: 'client-response' }]]);
  const env = montar(principal, { outros: { rastreio: manual }, conta: { gatilhos: { 'enviar rastreio': 'rastreio', 'outra coisa': 'naoexiste' } } });
  const etiquetas = (labels) => env.motor.evento({ event: 'conversation_updated', id: 7, account: { id: 1 }, status: 'open', labels, inbox_id: 1, contact_inbox: { source_id: '5535999990000' } });
  await env.cliente('oi');
  await env.atendente('Oi, aqui é a atendente');
  assert.equal(env.st().modo, 'humano');
  env.limpar();
  await etiquetas(['pedido-novo']);
  assert.equal(env.vistas().length, 0, 'etiqueta comum não dispara nada');
  await etiquetas(['pedido-novo', 'enviar-rastreio']);
  assert.deepEqual(env.vistas().filter((s) => s.tipo === 'texto').map((s) => s.texto), ['Seu pedido foi enviado!']);
  assert.ok(env.saida.some((s) => s.tipo === 'etiquetas' && s.etiquetas.join() === 'pedido-novo'), 'tira a etiqueta do gatilho');
  await env.cliente('recebi, obrigada');
  assert.equal(textos(env).at(-1), 'Obrigada pela resposta!');
  env.limpar();
  await etiquetas(['pedido-novo']); // eco da retirada: não dispara de novo
  await etiquetas(['pedido-novo', 'outra-coisa']); // fluxo que não é da conta: ignora
  assert.equal(env.saida.filter((s) => s.tipo === 'texto').length, 0);
  await etiquetas(['pedido-novo', 'enviar-rastreio']); // pode usar de novo
  assert.equal(env.saida.filter((s) => s.tipo === 'texto').at(-1).texto, 'Seu pedido foi enviado!');
});

test('atendente respondeu pelo celular numa conversa pendente: abre a conversa e o robô não recomeça o fluxo', async () => {
  const fluxo = grafo([[1, 'message', [['send_message', { message_text: 'Menu de boas-vindas' }]]]], [[0, 1]]);
  const env = montar(fluxo);
  await env.cliente('oi');
  env.limpar();
  // veio do celular: a ponte cria como mensagem enviada (sender = bot) com source_id celular:
  await env.motor.evento({ event: 'message_created', id: 900, message_type: 'outgoing', content: 'Boa tarde!', source_id: 'celular:ABC', account: { id: 1 },
    sender: { id: 1, type: 'agent_bot' }, conversation: { id: 7, status: 'pending' } });
  assert.equal(env.st().modo, 'humano');
  assert.ok(env.saida.some((s) => s.tipo === 'status' && s.status === 'open'), 'abriu a conversa');
  env.status = 'open'; // o Chatwoot já mostra aberta
  env.limpar();
  await env.cliente('Sim, vou ir no local de encontro');
  assert.equal(env.saida.filter((s) => s.tipo === 'texto').length, 0, 'não manda o menu de novo');
});

test('número na lista "sem robô": o robô não responde nada e abre a conversa pra equipe', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { criarSemRobo, chaveTelefone } = await import('../src/sem-robo.js');
  const semRobo = criarSemRobo({ raiz: fs.mkdtempSync(path.join(os.tmpdir(), 'semrobo-')) });
  semRobo.adicionar('1', ['(35) 99999-0000']); // o cliente do falso é +5535999990000
  assert.equal(chaveTelefone('553599990000'), chaveTelefone('5535999990000'), 'com e sem o 9 é o mesmo número');
  const fluxo = grafo([[1, 'message', [['send_message', { message_text: 'Bem-vindo!' }]]]], [[0, 1]]);
  const env = montar(fluxo, { semRobo });
  await env.cliente('oi');
  assert.equal(env.saida.filter((s) => s.tipo === 'texto').length, 0, 'não manda nada');
  assert.ok(env.saida.some((s) => s.tipo === 'status' && s.status === 'open'), 'abre a conversa');
  semRobo.remover('1', ['5535999990000']);
  env.limpar();
  await env.cliente('oi de novo');
  assert.equal(textos(env).at(-1), 'Bem-vindo!', 'saiu da lista: volta ao normal');
});

// condição pela origem do contato
test('campo veio_de_anuncio: convite só vai pra quem veio de anúncio', async () => {
  const { criarOrigemAnuncio } = await import('../src/origem-anuncio.js');
  const fluxo = grafo([
    [1, 'condition', [['evaluate_condition', { ruleType: 'all', conditions: [{ category: 'field', fieldName: 'veio_de_anuncio', fieldOperator: 'equal', fieldValue: 'sim' }] }]]],
    [2, 'message', [['send_message', { message_text: 'Convite' }]]],
    [3, 'message', [['send_message', { message_text: 'Olá' }]]],
  ], [[0, 1], [1, 2, 'always', { condition_result: 'success' }], [1, 3, 'always', { condition_result: 'failure' }]]);
  for (const anuncio of [true, false]) {
    const origem = criarOrigemAnuncio();
    if (anuncio) origem.marcar(1, '5535999990000');
    const env = montar(fluxo, { origem });
    await env.cliente('oi');
    assert.deepEqual(textos(env), [anuncio ? 'Convite' : 'Olá']);
  }
});

test('fluxo de exemplo carrega sem erro nem aviso e chega ao fim', async () => {
  const f = carregarGrafo(EXEMPLO);
  assert.deepEqual(f.avisos, []);
  const env = montar(f);
  await env.cliente('oi');
  await env.cliente('Joana');
  await env.cliente('Horários');
  assert.match(textos(env).at(-1), /segunda a sexta/);
});
