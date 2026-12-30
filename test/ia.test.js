// Testes da E3: bloco IA, menu inteligente e carrossel (IA falsa, sem chamar a Anthropic)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grafo, montar } from './grafo-falso.js';
import { criarIA } from '../src/grafo/ia.js';

const textos = (env) => env.vistas().filter((s) => s.tipo === 'texto').map((s) => s.texto);

// IA falsa: escolhe pela palavra-chave na mensagem
function iaFalsa(regras, { resposta = '' } = {}) {
  const chamadas = [];
  return {
    ativa: true, chamadas,
    async escolher(conta, o) {
      chamadas.push(o);
      const achou = Object.entries(regras).find(([palavra]) => o.mensagem.toLowerCase().includes(palavra));
      const chave = achou ? (typeof achou[1] === 'function' ? achou[1](o) : achou[1]) : o.reserva;
      return { chave, resposta };
    },
    async responder(conta, o) { chamadas.push(o); return resposta || null; },
  };
}

const aguarda = [5, 'wait_response', [['wait_for_response', { wait_indefinitely: true }], ['save_user_data', { field_name: 'pedido' }]]];

test('bloco IA: escolhe a saída pela intenção e guarda na variável', async () => {
  const ia = iaFalsa({ consulta: 'consulta', livro: 'livros' });
  const env = montar(grafo([
    aguarda,
    [1, 'ai', [['ai_call', { system_prompt: 'Marina', user_message: '{last_message}', fallback_output_key: 'nao_entendi', response_variable: 'ai.intencao',
      output_conditions: [{ output_key: 'consulta', prompt: 'quer consulta' }, { output_key: 'livros', prompt: 'quer livro' }] }]]],
    [2, 'message', [['send_message', { message_text: 'Vamos marcar sua consulta ({ai.intencao})' }]]],
    [3, 'message', [['send_message', { message_text: 'Livros' }]]],
    [4, 'message', [['send_message', { message_text: 'Não entendi' }]]],
  ], [[0, 5], [5, 1, 'always', { response_type: 'client-response' }], [1, 2, 'always', { output_key: 'consulta' }], [1, 3, 'always', { output_key: 'livros' }], [1, 4, 'always', { output_key: 'nao_entendi' }]]), { ia });
  await env.cliente('oi');
  await env.cliente('queria marcar uma consulta pra semana que vem');
  assert.deepEqual(textos(env), ['Vamos marcar sua consulta (consulta)']);
  assert.equal(ia.chamadas[0].sistema, 'Marina');
  assert.equal(ia.chamadas[0].mensagem, 'queria marcar uma consulta pra semana que vem');
  assert.deepEqual(ia.chamadas[0].opcoes.map((o) => o.chave), ['consulta', 'livros']);
});

test('bloco IA: nada combina -> saída reserva', async () => {
  const env = montar(grafo([
    [1, 'ai', [['ai_call', { fallback_output_key: 'nao_entendi', output_conditions: [{ output_key: 'consulta', prompt: 'x' }] }]]],
    [2, 'message', [['send_message', { message_text: 'consulta' }]]],
    [4, 'message', [['send_message', { message_text: 'Não entendi' }]]],
  ], [[0, 1], [1, 2, 'always', { output_key: 'consulta' }], [1, 4, 'always', { output_key: 'nao_entendi' }]]), { ia: iaFalsa({}) });
  await env.cliente('bom dia');
  assert.deepEqual(textos(env), ['Não entendi']);
});

test('bloco IA: responder automaticamente manda a resposta e segue', async () => {
  const env = montar(grafo([
    [1, 'ai', [['ai_call', { auto_send_response: true, fallback_output_key: 'duvida', output_conditions: [{ output_key: 'duvida', prompt: 'dúvida' }] }]]],
    [2, 'message', [['send_message', { message_text: 'Mais alguma coisa?' }]]],
  ], [[0, 1], [1, 2, 'always', { output_key: 'duvida' }]]), { ia: iaFalsa({ hora: 'duvida' }, { resposta: 'Atendemos das 8h às 18h 😊' }) });
  await env.cliente('que hora vocês abrem?');
  assert.deepEqual(textos(env), ['Atendemos das 8h às 18h 😊', 'Mais alguma coisa?']);
});

test('bloco IA: IA fora do ar e sem reserva -> passa pra equipe', async () => {
  const falha = { ativa: true, escolher: async () => null, responder: async () => null };
  const env = montar(grafo([
    [1, 'ai', [['ai_call', { output_conditions: [{ output_key: 'a', prompt: 'a' }] }]]],
    [2, 'message', [['send_message', { message_text: 'a' }]]],
    [3, 'message', [['send_message', { message_text: 'b' }]]],
  ], [[0, 1], [1, 2, 'always', { output_key: 'a' }], [1, 3, 'always', { output_key: 'b' }]]), { ia: falha });
  await env.cliente('oi');
  assert.deepEqual(textos(env), []);
  assert.equal(env.st().modo, 'humano');
});

test('menu inteligente: escreveu em vez de tocar -> IA acha a opção', async () => {
  const ia = iaFalsa({ emagrec: (o) => `op${o.opcoes.findIndex((x) => /Emagrecimento/.test(x.descricao)) + 1}` });
  const env = montar(grafo([
    [1, 'interactive_menu', [['send_interactive_menu', { message: 'O que você quer cuidar?', menuType: 'list', options: [{ id: 'a', title: '😴 Ansiedade e sono' }, { id: 'b', title: '🔥 Emagrecimento' }] }]]],
    [2, 'message', [['send_message', { message_text: 'Ansiedade' }]]],
    [3, 'message', [['send_message', { message_text: 'Kits de emagrecimento' }]]],
  ], [[0, 1], [1, 2, 'menu_option', { option_id: 'a' }], [1, 3, 'menu_option', { option_id: 'b' }]]), { ia });
  await env.cliente('oi');
  await env.cliente('quero perder uns quilos, emagrecer mesmo');
  assert.deepEqual(textos(env), ['Kits de emagrecimento']);
  assert.match(ia.chamadas[0].sistema, /O que você quer cuidar/);
});

test('menu inteligente: IA diz nenhuma -> "Não entendi" de sempre', async () => {
  const env = montar(grafo([
    [1, 'interactive_menu', [['send_interactive_menu', { message: 'Escolha', menuType: 'list', options: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] }]]],
    [2, 'message', [['send_message', { message_text: 'A' }]]],
  ], [[0, 1], [1, 2, 'menu_option', { option_id: 'a' }]]), { ia: iaFalsa({}) });
  await env.cliente('oi');
  await env.cliente('blablabla');
  assert.equal(textos(env)[0], 'Não entendi 🤔 Escolhe uma das opções abaixo:');
});

const carrossel = [1, 'carousel', [['send_carousel', { text: 'Kits de *ansiedade* 👇', carousel: [
  { card_id: 'k1', media_kind: 'image', image: 'https://x/k1.jpg', text: '*Kit Azul*\nR$ 99,90', buttons: [{ id: 'quero_k1', text: '🛒 Quero esse kit', type: 'REPLY' }, { id: 'voltar_k1', text: '⬅️ Outras categorias', type: 'REPLY' }] },
  { card_id: 'k2', media_kind: 'image', image: 'https://x/k2.jpg', text: '*Kit Verde*\nR$ 99,90', buttons: [{ id: 'quero_k2', text: '🛒 Quero esse kit', type: 'REPLY' }, { id: 'voltar_k2', text: '⬅️ Outras categorias', type: 'REPLY' }] },
] }]]];
const ligCarrossel = [[0, 1], [1, 2, 'carousel_button', { button_id: 'quero_k1' }], [1, 3, 'carousel_button', { button_id: 'quero_k2' }],
  [1, 4, 'carousel_button', { button_id: 'voltar_k1' }], [1, 4, 'carousel_button', { button_id: 'voltar_k2' }], [1, 5, 'carousel_fallback', {}]];
const fimCarrossel = [[2, 'message', [['send_message', { message_text: 'Kit 1 escolhido' }]]], [3, 'message', [['send_message', { message_text: 'Kit 2 escolhido' }]]],
  [4, 'message', [['send_message', { message_text: 'Categorias' }]]], [5, 'message', [['send_message', { message_text: 'Ficou com dúvida?' }]]]];

test('carrossel: cards viram imagem com legenda + escolha sem repetir "Outras categorias"', async () => {
  const env = montar(grafo([carrossel, ...fimCarrossel], ligCarrossel));
  await env.cliente('oi');
  const v = env.vistas();
  assert.equal(v[0].texto, 'Kits de *ansiedade* 👇');
  assert.deepEqual(v.filter((s) => s.tipo === 'midia').map((s) => [s.url, s.legenda]), [['https://x/k1.jpg', '*Kit Azul*\nR$ 99,90'], ['https://x/k2.jpg', '*Kit Verde*\nR$ 99,90']]);
  const menu = v.find((s) => s.tipo === 'menu');
  assert.equal(menu.opcoes.length, 3);
  await env.cliente('Quero esse kit: Kit Verde');
  assert.equal(textos(env).at(-1), 'Kit 2 escolhido');
});

test('carrossel: "Outras categorias" e escrita livre pela IA', async () => {
  const env = montar(grafo([carrossel, ...fimCarrossel], ligCarrossel));
  await env.cliente('oi');
  await env.cliente('⬅️ Outras categorias');
  assert.equal(textos(env).at(-1), 'Categorias');

  const ia = iaFalsa({ primeiro: 'op1' });
  const env2 = montar(grafo([carrossel, ...fimCarrossel], ligCarrossel), { ia });
  await env2.cliente('oi');
  await env2.cliente('vou querer o primeiro');
  assert.equal(textos(env2).at(-1), 'Kit 1 escolhido');
});

test('criarIA: sem chave fica desligada; com limite estourado devolve null', async () => {
  assert.equal(criarIA({ chave: '', log: () => {} }).ativa, false);
  const ia = criarIA({ chave: 'x', limites: { padrao: 0 }, log: () => {} });
  assert.equal(await ia.escolher('1', { mensagem: 'oi', opcoes: [{ chave: 'a' }] }), null);
});
