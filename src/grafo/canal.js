// Envio das mensagens do robô.
// - CanalMeta: manda direto pela API oficial (Cloud API) e ESPELHA no Chatwoot com source_id = id da Meta
//   (o Chatwoot vê o source_id e não reenvia). Dá tudo que a Leona faz: lista com rótulo próprio, rodapé,
//   descrição, botão de link, reação, "digitando", áudio como mensagem de voz.
// - CanalChatwoot: sem credencial da Meta (ou outro canal), manda pelo próprio Chatwoot, com o que ele suporta.
import { spawn } from 'node:child_process';

const META = process.env.META_GRAPH_URL ?? 'https://graph.facebook.com/v24.0';
const corta = (s, n) => { const a = [...(s ?? '')]; return a.length <= n ? a.join('') : a.slice(0, n - 1).join('').trimEnd() + '…'; };
const tam = (s) => [...(s ?? '')].length;

// O WhatsApp entrega celular do Brasil SEM o 9 (55 35 9999-1234). Enviar com o 9 funciona igual e bate
// com a lista de teste da Meta (lá o número fica com o 9; sem ele a Meta dá erro 131030).
export function comNove(n) {
  const d = (n ?? '').toString().replace(/\D/g, '');
  return /^55\d{2}[6-9]\d{7}$/.test(d) ? `${d.slice(0, 4)}9${d.slice(4)}` : d;
}

// corta no fim de palavra quando der
function cortaPalavra(s, n) {
  if (tam(s) <= n) return s;
  const a = [...s].slice(0, n - 1).join('');
  const i = a.lastIndexOf(' ');
  return (i > n * 0.5 ? a.slice(0, i) : a).trimEnd() + '…';
}

// Ajusta o menu da Leona aos limites da API oficial:
// botão = até 3 opções e título até 20; lista = até 10 linhas, título até 24, descrição até 72.
// A Leona (API não oficial) aceita títulos longos; aqui o título é cortado e o texto inteiro vai pra descrição.
export function ajustarMenu({ tipo = 'list', opcoes = [] }) {
  const lista = opcoes.slice(0, 10);
  const cabeBotao = lista.length <= 3 && lista.every((o) => tam(o.title) <= 20 && !o.description);
  const formato = tipo === 'button' && cabeBotao ? 'button' : 'list';
  const limite = formato === 'button' ? 20 : 24;
  const usados = new Set();
  const itens = lista.map((o, i) => {
    let titulo = cortaPalavra((o.title ?? '').trim() || `Opção ${i + 1}`, limite);
    while (usados.has(titulo)) titulo = corta(titulo, limite - 3) + ` ${i + 1}`;
    usados.add(titulo);
    const cortado = titulo !== (o.title ?? '').trim();
    const descricao = corta([cortado ? o.title.trim() : '', o.description ?? ''].filter(Boolean).join(' · '), 72);
    return { id: String(o.id ?? `opt_${i}`), titulo, descricao, original: o.title ?? '' };
  });
  return { formato, itens };
}

// ---------- download com cache (o mesmo áudio vai pra muita gente) ----------
const cacheArquivos = new Map();
const LIMITE_CACHE = 80 * 1024 * 1024;
let usoCache = 0;

export async function baixar(url) {
  const c = cacheArquivos.get(url);
  if (c) { cacheArquivos.delete(url); cacheArquivos.set(url, c); return c; }
  const resp = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!resp.ok) throw new Error(`não baixou ${url}: ${resp.status}`);
  const buffer = Buffer.from(await resp.arrayBuffer());
  if (buffer.length > 64 * 1024 * 1024) throw new Error(`arquivo grande demais (${buffer.length} bytes)`);
  const nomeUrl = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'arquivo');
  const arq = { buffer, tipo: (resp.headers.get('content-type') ?? 'application/octet-stream').split(';')[0], nome: nomeUrl };
  cacheArquivos.set(url, arq);
  usoCache += buffer.length;
  for (const [k, v] of cacheArquivos) { if (usoCache <= LIMITE_CACHE) break; cacheArquivos.delete(k); usoCache -= v.buffer.length; }
  return arq;
}

// MP3/M4A -> OGG/Opus (exigência da Meta pra aparecer como mensagem de voz). Sem ffmpeg: devolve null.
export function paraOggOpus(buffer) {
  return new Promise((resolve) => {
    let p;
    try { p = spawn(process.env.FFMPEG ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ac', '1', '-c:a', 'libopus', '-b:a', '48k', '-f', 'ogg', 'pipe:1']); }
    catch { return resolve(null); }
    const partes = [];
    p.on('error', () => resolve(null));
    p.stdout.on('data', (d) => partes.push(d));
    p.on('close', (code) => resolve(code === 0 && partes.length ? Buffer.concat(partes) : null));
    p.stdin.on('error', () => {});
    p.stdin.end(buffer);
  });
}

const ehOgg = (arq) => /ogg|opus/.test(arq.tipo) || /\.(ogg|opus)$/i.test(arq.nome);

// arquivo pronto pra enviar: tipo certo e, se for voz, convertido pra ogg
export async function prepararArquivo({ url, nome, tipoConteudo, voz }) {
  let arq = await baixar(url);
  arq = { ...arq, nome: nome || arq.nome, tipo: tipoConteudo || arq.tipo };
  if (arq.tipo === 'audio/opus') arq.tipo = 'audio/ogg';
  let ehVoz = false;
  if (voz) {
    if (ehOgg(arq)) { arq.tipo = 'audio/ogg'; ehVoz = true; }
    else {
      const ogg = await paraOggOpus(arq.buffer);
      if (ogg) { arq = { buffer: ogg, tipo: 'audio/ogg', nome: arq.nome.replace(/\.\w+$/, '') + '.ogg' }; ehVoz = true; }
    }
  }
  return { ...arq, ehVoz };
}

// ---------- Canal pelo Chatwoot (reserva) ----------
export function criarCanalChatwoot(cw, log = console.log) {
  const ctxResposta = (alvo, contexto) => (contexto && alvo.ultimoMsgId ? { in_reply_to: alvo.ultimoMsgId } : undefined);
  return {
    nome: 'chatwoot',
    texto: (alvo, texto, { contexto } = {}) => cw.criarMensagem(alvo.conta, alvo.conversa, { content: texto, content_attributes: ctxResposta(alvo, contexto) }),
    async midia(alvo, m) {
      const arq = await prepararArquivo(m);
      return cw.criarMensagemArquivo(alvo.conta, alvo.conversa, { content: m.legenda || undefined, is_voice_message: arq.ehVoz || undefined }, arq);
    },
    contato: (alvo, c) => cw.criarMensagem(alvo.conta, alvo.conversa, { content: `👤 ${c.nome}\n📞 ${c.telefone}${c.email ? `\n✉️ ${c.email}` : ''}` }),
    async menu(alvo, m) {
      if (m.tipo === 'url' || m.tipo === 'call') {
        const link = m.tipo === 'url' ? m.url : `tel:${m.telefone}`;
        return cw.criarMensagem(alvo.conta, alvo.conversa, { content: [m.texto, `${m.rotuloLink ?? ''} ${link}`.trim(), m.rodape].filter(Boolean).join('\n\n') });
      }
      const { itens } = ajustarMenu({ tipo: m.tipo, opcoes: m.opcoes });
      await cw.criarMensagem(alvo.conta, alvo.conversa, {
        content: m.texto, content_type: 'input_select',
        content_attributes: { items: itens.map((i) => ({ title: i.titulo, value: i.id, description: i.descricao || undefined })) },
      });
      return itens;
    },
    digitando: (alvo) => cw.digitando(alvo.conta, alvo.conversa, true).catch(() => {}),
    reagir: async () => {}, // o Chatwoot não manda reação
    // template pelo Chatwoot (template_params): sem parâmetro de cabeçalho nem payload de botão
    template: (alvo, t) => cw.template(alvo.conta, alvo.conversa, {
      nome: t.nome, idioma: t.idioma, categoria: t.categoria ?? 'UTILITY', params: (t.corpo ?? []).map((p) => p.texto), texto: t.texto || `📋 ${t.nome}`,
    }),
    notificar: async () => { throw new Error('a caixa não tem envio direto pela Meta'); },
  };
}

// ---------- Canal direto pela Meta + espelho no Chatwoot ----------
export function criarCanalMeta({ cw, caixas, token, log = console.log, armazem }) {
  // caixas: { [inboxId]: { metaPhoneId, metaToken: 'NOME_DA_VARIAVEL' } }
  const credencial = (alvo) => {
    const c = caixas?.[String(alvo.caixa)];
    const t = c && token(c.metaToken);
    return c && t ? { phone: c.metaPhoneId, token: t } : null;
  };

  async function meta(cred, caminho, corpo, form) {
    const resp = await fetch(`${META}/${cred.phone}/${caminho}`, {
      method: 'POST',
      headers: form ? { authorization: `Bearer ${cred.token}` } : { authorization: `Bearer ${cred.token}`, 'content-type': 'application/json' },
      body: form ?? JSON.stringify(corpo),
      signal: AbortSignal.timeout(60_000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(`Meta ${caminho}: ${resp.status} ${json.error?.message ?? ''} (${json.error?.code ?? ''})`);
    return json;
  }

  const enviar = async (cred, alvo, tipo, conteudo, contexto) => {
    const r = await meta(cred, 'messages', {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: comNove(alvo.para), type: tipo, [tipo]: conteudo,
      ...(contexto && alvo.ultimoWamid ? { context: { message_id: alvo.ultimoWamid } } : {}),
    });
    return r.messages?.[0]?.id;
  };

  // espelho no Chatwoot: falha aqui não pode derrubar o atendimento (a mensagem já saiu)
  const espelhar = async (alvo, fn) => { try { await fn(); } catch (e) { log(`[aviso] espelho no Chatwoot falhou ${alvo.conta}:${alvo.conversa}: ${e.message}`); } };

  // id de mídia na Meta vale 30 dias: guarda 25 por (número, url)
  async function idMidia(cred, url, arq) {
    const chave = `${cred.phone}|${url}|${arq.ehVoz ? 'voz' : ''}`;
    const cache = armazem?.dados?.midiasMeta?.[chave];
    if (cache && cache.ate > Date.now()) return cache.id;
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', arq.tipo);
    form.append('file', new Blob([arq.buffer], { type: arq.tipo }), arq.nome);
    const { id } = await meta(cred, 'media', null, form);
    if (armazem) { (armazem.dados.midiasMeta ??= {})[chave] = { id, ate: Date.now() + 25 * 86_400_000 }; armazem.salvar(); }
    return id;
  }

  const reserva = criarCanalChatwoot(cw, log);

  return {
    nome: 'meta',
    temMeta: (alvo) => !!credencial(alvo),

    async texto(alvo, texto, { contexto } = {}) {
      const cred = credencial(alvo);
      if (!cred) return reserva.texto(alvo, texto, { contexto });
      const wamid = await enviar(cred, alvo, 'text', { body: texto, preview_url: /https?:\/\//.test(texto) }, contexto);
      await espelhar(alvo, () => cw.criarMensagem(alvo.conta, alvo.conversa, {
        content: texto, source_id: wamid, content_attributes: contexto && alvo.ultimoMsgId ? { in_reply_to: alvo.ultimoMsgId } : undefined,
      }));
    },

    async midia(alvo, m) {
      const cred = credencial(alvo);
      if (!cred) return reserva.midia(alvo, m);
      const arq = await prepararArquivo(m);
      const tipo = m.tipo === 'sticker' ? 'sticker' : ['image', 'video', 'audio'].includes(m.tipo) ? m.tipo : 'document';
      const conteudo = { id: await idMidia(cred, m.url, arq) };
      if (m.legenda && ['image', 'video', 'document'].includes(tipo)) conteudo.caption = m.legenda;
      if (tipo === 'document') conteudo.filename = arq.nome;
      if (tipo === 'audio' && arq.ehVoz) conteudo.voice = true;
      const wamid = await enviar(cred, alvo, tipo, conteudo, m.contexto);
      await espelhar(alvo, () => cw.criarMensagemArquivo(alvo.conta, alvo.conversa,
        { content: m.legenda || undefined, source_id: wamid, is_voice_message: arq.ehVoz || undefined }, arq));
    },

    async contato(alvo, c) {
      const cred = credencial(alvo);
      if (!cred) return reserva.contato(alvo, c);
      const digitos = (c.telefone ?? '').replace(/\D/g, '');
      const wamid = await enviar(cred, alvo, 'contacts', [{
        name: { formatted_name: c.nome, first_name: c.nome },
        phones: [{ phone: `+${digitos}`, wa_id: digitos, type: 'CELL' }],
        ...(c.email ? { emails: [{ email: c.email, type: 'WORK' }] } : {}),
        ...(c.empresa ? { org: { company: c.empresa } } : {}),
        ...(c.url ? { urls: [{ url: c.url, type: 'WORK' }] } : {}),
      }]);
      await espelhar(alvo, () => cw.criarMensagem(alvo.conta, alvo.conversa, { content: `👤 ${c.nome}\n📞 ${c.telefone}`, source_id: wamid }));
    },

    // devolve os itens enviados (com o título cortado) pro motor reconhecer a resposta
    async menu(alvo, m) {
      const cred = credencial(alvo);
      if (!cred) return reserva.menu(alvo, m);
      const corpo = { body: { text: corta(m.texto || ' ', 1024) } };
      if (m.rodape) corpo.footer = { text: corta(m.rodape, 60) };

      if (m.tipo === 'url' || m.tipo === 'call') {
        const url = m.tipo === 'url' ? m.url : `tel:+${(m.telefone ?? '').replace(/\D/g, '')}`;
        const wamid = await enviar(cred, alvo, 'interactive', {
          type: 'cta_url', ...corpo, action: { name: 'cta_url', parameters: { display_text: corta(m.rotuloLink || 'Abrir', 20), url } },
        });
        await espelhar(alvo, () => cw.criarMensagem(alvo.conta, alvo.conversa, { content: `${m.texto}\n\n🔗 ${m.rotuloLink || 'Abrir'}: ${url}`, source_id: wamid }));
        return [];
      }

      const { formato, itens } = ajustarMenu({ tipo: m.tipo, opcoes: m.opcoes });
      const interativo = formato === 'button'
        ? { type: 'button', ...corpo, action: { buttons: itens.map((i) => ({ type: 'reply', reply: { id: i.id, title: i.titulo } })) } }
        : {
          type: 'list', ...corpo,
          action: {
            button: corta(m.rotulo || 'Ver opções', 20),
            sections: [{ rows: itens.map((i) => ({ id: i.id, title: i.titulo, ...(i.descricao ? { description: i.descricao } : {}) })) }],
          },
        };
      const wamid = await enviar(cred, alvo, 'interactive', interativo);
      await espelhar(alvo, () => cw.criarMensagem(alvo.conta, alvo.conversa, {
        content: m.texto, content_type: 'input_select', source_id: wamid,
        content_attributes: { items: itens.map((i) => ({ title: i.titulo, value: i.id })) },
      }));
      return itens;
    },

    // "digitando..." (marca a última mensagem do cliente como lida; a Meta mostra por até 25s)
    async digitando(alvo) {
      const cred = credencial(alvo);
      if (!cred || !alvo.ultimoWamid) return reserva.digitando(alvo);
      await meta(cred, 'messages', { messaging_product: 'whatsapp', status: 'read', message_id: alvo.ultimoWamid, typing_indicator: { type: 'text' } })
        .catch((e) => log(`[aviso] digitando: ${e.message}`));
    },

    async reagir(alvo, emoji) {
      const cred = credencial(alvo);
      if (!cred || !alvo.ultimoWamid) return;
      await enviar(cred, alvo, 'reaction', { message_id: alvo.ultimoWamid, emoji }).catch((e) => log(`[aviso] reação: ${e.message}`));
    },

    // template aprovado: t = { nome, idioma, corpo: [{ texto, nome? }], cabecalho?, botoes: [{ indice, payload }], texto (pro espelho) }
    template: (alvo, t) => enviarTemplate(alvo, t),

    // aviso pro WhatsApp de alguém da equipe (não vira conversa no Chatwoot). Texto livre só chega se a pessoa
    // falou com o número nas últimas 24h (a Meta aceita e falha depois); com template chega sempre.
    async notificar(alvo, { telefone, texto, template }) {
      const cred = credencial(alvo);
      if (!cred) throw new Error('a caixa não tem envio direto pela Meta');
      const destino = { ...alvo, para: telefone, semEspelho: true };
      if (template) return enviarTemplate(destino, template);
      return enviar(cred, destino, 'text', { body: texto });
    },
  };

  async function enviarTemplate(alvo, t) {
    const cred = credencial(alvo);
    if (!cred) return reserva.template(alvo, t);
    const components = [];
    if (t.cabecalho) components.push({ type: 'header', parameters: [{ type: 'text', text: t.cabecalho }] });
    if (t.corpo?.length) {
      components.push({ type: 'body', parameters: t.corpo.map((p) => ({ type: 'text', text: p.texto, ...(p.nome ? { parameter_name: p.nome } : {}) })) });
    }
    for (const b of t.botoes ?? []) {
      components.push({ type: 'button', sub_type: 'quick_reply', index: String(b.indice), parameters: [{ type: 'payload', payload: b.payload }] });
    }
    const wamid = await enviar(cred, alvo, 'template', { name: t.nome, language: { code: t.idioma ?? 'pt_BR' }, ...(components.length ? { components } : {}) });
    if (!alvo.semEspelho) {
      await espelhar(alvo, () => cw.criarMensagem(alvo.conta, alvo.conversa, { content: t.texto || `📋 Template ${t.nome}`, source_id: wamid }));
    }
    return wamid;
  }
}
