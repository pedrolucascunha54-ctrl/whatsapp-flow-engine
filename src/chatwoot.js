// Cliente da API do Chatwoot (só o que o robô usa). Toda chamada recebe a conta e a conversa (display_id).
export function criarChatwoot({ url, token }) {
  const base = url.replace(/\/$/, '');

  async function chamar(conta, metodo, caminho, corpo) {
    const resp = await fetch(`${base}/api/v1/accounts/${conta}${caminho}`, {
      method: metodo,
      headers: { 'content-type': 'application/json', api_access_token: token(conta) },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) throw new Error(`Chatwoot ${metodo} ${caminho}: ${resp.status} ${await resp.text()}`);
    return resp.status === 204 ? null : resp.json();
  }

  const mensagem = (conta, conversa, corpo) =>
    chamar(conta, 'POST', `/conversations/${conversa}/messages`, { message_type: 'outgoing', ...corpo });

  return {
    texto: (c, v, content) => mensagem(c, v, { content }),

    // input_select vira botões (até 3) ou lista (até 10) no canal WhatsApp Cloud do Chatwoot.
    // A resposta do cliente chega como texto = título do item escolhido.
    menu: (c, v, content, titulos) => mensagem(c, v, {
      content, content_type: 'input_select',
      content_attributes: { items: titulos.map((t) => ({ title: t, value: t })) },
    }),

    // mensagem fora da janela de 24h. Formato de processed_params: conferir na etapa 2 com a versão instalada.
    template: (c, v, { nome, idioma, categoria, params, texto }) => mensagem(c, v, {
      content: texto,
      template_params: {
        name: nome, category: categoria, language: idioma,
        processed_params: Object.fromEntries(params.map((p, i) => [String(i + 1), p])),
      },
    }),

    nota: (c, v, content) => mensagem(c, v, { content, private: true }),

    etiquetas: async (c, v) => (await chamar(c, 'GET', `/conversations/${v}/labels`)).payload ?? [],

    // esse endpoint SUBSTITUI a lista inteira
    definirEtiquetas: (c, v, labels) => chamar(c, 'POST', `/conversations/${v}/labels`, { labels }),

    atribuirEquipe: (c, v, teamId) => chamar(c, 'POST', `/conversations/${v}/assignments`, { team_id: teamId }),

    status: (c, v, status) => chamar(c, 'POST', `/conversations/${v}/toggle_status`, { status }),

    equipes: async (c) => {
      const r = await chamar(c, 'GET', '/teams');
      return Array.isArray(r) ? r : r.payload ?? [];
    },

    // ----- usados pelo motor de grafo (formato Leona) -----

    // mensagem com corpo livre (content_type, content_attributes, source_id...).
    // Com source_id preenchido o Chatwoot NÃO reenvia pro WhatsApp: serve pra espelhar o que o robô mandou direto pela Meta.
    criarMensagem: (c, v, corpo) => mensagem(c, v, corpo),

    // mensagem com arquivo (multipart). campos: content, source_id, is_voice_message...
    criarMensagemArquivo: async (c, v, campos, arquivo) => {
      const form = new FormData();
      form.append('message_type', 'outgoing');
      for (const [k, val] of Object.entries(campos)) if (val !== undefined && val !== null) form.append(k, String(val));
      form.append('attachments[]', new Blob([arquivo.buffer], { type: arquivo.tipo }), arquivo.nome);
      const resp = await fetch(`${base}/api/v1/accounts/${c}/conversations/${v}/messages`, {
        method: 'POST', headers: { api_access_token: token(c) }, body: form, signal: AbortSignal.timeout(60_000),
      });
      if (!resp.ok) throw new Error(`Chatwoot anexo: ${resp.status} ${await resp.text()}`);
      return resp.json();
    },

    // atributos personalizados da CONVERSA (o token do Agent Bot pode; o do contato não). Substitui o objeto inteiro.
    atributosConversa: (c, v, custom_attributes) => chamar(c, 'POST', `/conversations/${v}/custom_attributes`, { custom_attributes }),

    conversa: (c, v) => chamar(c, 'GET', `/conversations/${v}`),

    digitando: (c, v, ligado) => chamar(c, 'POST', `/conversations/${v}/toggle_typing_status`, { typing_status: ligado ? 'on' : 'off' }),
  };
}
