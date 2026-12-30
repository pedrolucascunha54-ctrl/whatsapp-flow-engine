// Motor de fluxo no formato da Leona (plataforma E1: base de conversa).
// Blocos: Início, Mensagem (texto, mídia, voz, arquivo, contato, figurinha, pausa, digitando), Aguarda Resposta
// (tempo limite, espera sem fim, agrupar mensagens, responder citando, reagir, salvar em campo), Menu (lista, botões,
// link, ligação, outra resposta, tempo esgotado), Menu legado, Etiquetas, Manipulador e Condicional completo.
// E2 (tempo e roteamento): Intervalo inteligente, Template, Controle de atendimento, Departamento, Distribuidor,
// Conexão de fluxo e Notificação.
// E3 (IA): bloco IA (escolhe a saída pela intenção e/ou responde), menu inteligente (texto ou áudio fora das opções)
// e Carrossel (cards com imagem + escolha).
// Blocos das próximas etapas passam adiante com uma nota pra equipe.
import { randomUUID } from 'node:crypto';
import { avaliar, numero, agoraNoFuso } from './condicao.js';

const SEG = 1000;
const UNIDADE = { seconds: SEG, minutes: 60 * SEG, hours: 3600 * SEG, days: 86400 * SEG };
const JANELA = 24 * 3600 * SEG;
const MENU_PADRAO = 2 * 86400 * SEG; // timeout 0 no menu = 2 dias (padrão da Leona)
const DIAS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
// Controle de atendimento: nomes da Leona -> status do Chatwoot
const STATUS = {
  aguardando: 'pending', atendimento: 'open', em_atendimento: 'open', resolvidos: 'resolved', resolvido: 'resolved',
  waiting: 'pending', in_progress: 'open', pending: 'pending', open: 'open', resolved: 'resolved',
};

export const relogio = { agora: () => Date.now() };

const NOMES_BLOCO = {
  notification: 'Notificação', chat_controller: 'Controle de atendimento', department: 'Departamento', distributor: 'Distribuidor',
  smart_interval: 'Intervalo inteligente', template: 'Template', connection_flow: 'Conexão de fluxo', integration: 'Integração HTTP',
  ai: 'IA', ai_agent: 'Agente de IA', pixel: 'Pixel', pix: 'PIX', carousel: 'Carrossel', approved_sale: 'Venda aprovada',
  payment: 'Pagamento', leona_pay: 'Pagamento', kanban: 'Kanban', call_lead: 'Ligação', kieai: 'Kie.ai',
};

export const normalizar = (s) => (s ?? '').toString().normalize('NFD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();

const tipoAnexo = (t) => ({ image: 'image', audio: 'audio', video: 'video', file: 'document', document: 'document', sticker: 'image' }[t] ?? 'document');

export class MotorGrafo {
  constructor({ canal, cw, armazem, fluxos, contas, log = console.log, dormir, ia = null, semRobo = null, origem = null }) {
    Object.assign(this, { canal, cw, db: armazem, fluxos, contas, log, ia, semRobo, origem });
    this.dormir = dormir ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.filas = new Map();
    this.interromper = new Set();
    this.db.dados.contatos ??= {};
    this.db.dados.globais ??= {};
  }

  serial(chave, fn) {
    const anterior = this.filas.get(chave) ?? Promise.resolve();
    const atual = anterior.then(fn, fn).finally(() => { if (this.filas.get(chave) === atual) this.filas.delete(chave); });
    this.filas.set(chave, atual);
    return atual;
  }

  fluxoDa(conta) { return this.fluxos[this.contas[conta]?.fluxo]; }

  // fluxos que a conta pode usar (o principal + outrosFluxos): a Conexão de fluxo nunca sai da própria empresa
  fluxosDaConta(conta) {
    const c = this.contas[conta];
    return c ? [c.fluxo, ...(c.outrosFluxos ?? [])].filter((n) => this.fluxos[n]) : [];
  }

  // a conversa pode estar rodando outro fluxo da conta (depois de uma Conexão de fluxo)
  fluxoConversa(conta, st) {
    const atual = st?.fluxoAtual;
    return atual && this.fluxosDaConta(conta).includes(atual) ? this.fluxos[atual] : this.fluxoDa(conta);
  }

  async evento(p) {
    const tipo = p.event;
    const conta = String(p.account?.id ?? p.account_id ?? p.conversation?.account_id ?? '');
    const conversa = tipo?.startsWith('conversation') ? p.id : p.conversation?.id;
    const fluxo = this.fluxoDa(conta);
    if (!fluxo || !conversa) return;
    const ctx = { conta, conversa: String(conversa), fluxo, chave: `${conta}:${conversa}` };
    // número na lista "sem robô" da conta: não faz nada (só abre a conversa pra equipe ver)
    if (this.semRobo) {
      const st = this.db.conversa(ctx.chave);
      const tel = p.conversation?.meta?.sender?.phone_number ?? p.meta?.sender?.phone_number
        ?? (p.sender?.type === 'contact' ? p.sender.phone_number : null) ?? st.contato?.telefone ?? st.para;
      if (tel && this.semRobo.tem(conta, tel)) {
        const entrada = tipo === 'message_created' && (p.message_type === 'incoming' || p.message_type === 0);
        const status = p.conversation?.status ?? p.status;
        if (entrada && status === 'pending') await this.cw.status(conta, ctx.conversa, 'open').catch(() => {});
        return;
      }
    }

    // atendente respondeu: avisa já (fora da fila) pra cortar uma sequência longa de mensagens no meio
    if (tipo === 'message_created' && !p.private && (p.sender?.type === 'user' || String(p.source_id ?? '').startsWith('celular:')) && (p.message_type === 'outgoing' || p.message_type === 1)) {
      this.interromper.add(ctx.chave);
    }

    return this.serial(ctx.chave, async () => {
      ctx.st = this.db.conversa(ctx.chave);
      ctx.fluxo = this.fluxoConversa(conta, ctx.st);
      try {
        if (tipo === 'message_created') await this.mensagem(ctx, p);
        else if (tipo === 'conversation_status_changed' || tipo === 'conversation_resolved') {
          this.lerConversa(ctx.st, p);
          await this.statusMudou(ctx, p.status ?? 'resolved');
        } else if (tipo === 'conversation_updated') {
          const antes = ctx.st.etiquetasConversa ?? [];
          this.lerConversa(ctx.st, p);
          await this.gatilhoEtiqueta(ctx, antes);
        }
      } catch (e) {
        this.log(`[erro] ${ctx.chave} ${tipo}: ${e.message}`);
      }
      await this.sincronizar(ctx);
      this.db.salvar();
    });
  }

  lerConversa(st, c) {
    if (!c) return;
    if (c.status) st.status = c.status;
    if (Array.isArray(c.labels)) st.etiquetasConversa = c.labels;
    const resp = c.meta?.assignee;
    if (resp !== undefined) st.atendente = resp?.id ?? null;
    st.caixa = c.inbox_id ?? st.caixa;
    st.para = c.contact_inbox?.source_id ?? st.para;
  }

  // ---------- mensagens ----------

  async mensagem(ctx, p) {
    const { st } = ctx;
    const entrada = p.message_type === 'incoming' || p.message_type === 0;
    const deAtendente = p.sender?.type === 'user' || String(p.source_id ?? '').startsWith('celular:'); // celular: o dono respondeu pelo WhatsApp
    this.lerConversa(st, p.conversation);

    if (p.private) return deAtendente && this.comando(ctx, (p.content ?? '').trim());
    if (!entrada) {
      if (deAtendente) {
        this.interromper.delete(ctx.chave);
        this.cancelarEsperas(ctx);
        Object.assign(st, { modo: 'humano', no: null, espera: null });
        // pendente = "o robô cuida"; atendente respondeu (painel ou celular): abre, senão a próxima mensagem do cliente recomeça o fluxo
        if (st.status === 'pending') {
          await this.cw.status(ctx.conta, ctx.conversa, 'open').catch((e) => this.log(`[erro] ${ctx.chave} abrir: ${e.message}`));
          st.status = 'open';
        }
      }
      return;
    }

    if (st.vistos?.includes(p.id)) return;
    st.vistos = [...(st.vistos ?? []).slice(-19), p.id];
    const s = p.sender ?? {};
    st.contato = { id: s.id ?? st.contato?.id, nome: s.name ?? st.contato?.nome, telefone: s.phone_number ?? st.contato?.telefone, email: s.email ?? st.contato?.email };
    st.para ??= (s.phone_number ?? '').replace(/\D/g, '');
    st.ultimoWamid = p.source_id ?? st.ultimoWamid;
    st.ultimoMsgId = p.id;
    st.ultimaEntrada = relogio.agora();

    const anexo = p.attachments?.[0];
    const recebida = {
      texto: (p.content ?? '').trim(),
      anexo: anexo ? { tipo: tipoAnexo(anexo.file_type), url: anexo.data_url } : null,
    };
    // texto E link do anexo (foto com legenda): a IA precisa ver a imagem mesmo quando vem com texto
    st.ultimaMensagem = [recebida.texto, recebida.anexo?.url].filter(Boolean).join('\n');
    this.lembrarConversa(ctx, 'cliente', recebida.texto || (recebida.anexo ? `[${recebida.anexo.tipo}]` : ''));

    if (st.modo === 'humano' && st.status !== 'pending') return;
    // o bloco onde a conversa estava foi apagado no editor (tela Fluxos): passa pra equipe em vez de travar
    if (st.modo === 'bot' && st.no && !ctx.fluxo?.nos.has(String(st.no))) {
      this.cancelarEsperas(ctx);
      Object.assign(st, { modo: 'humano', no: null, espera: null });
      await this.cw.nota(ctx.conta, ctx.conversa, 'O robô parou aqui: o bloco em que esta conversa estava foi apagado do fluxo. Continue o atendimento.').catch(() => {});
      if (st.status === 'pending') await this.cw.status(ctx.conta, ctx.conversa, 'open').catch(() => {});
      return;
    }
    if (st.modo === 'bot' && st.espera) return this.responder(ctx, recebida);

    // fluxo já terminou nesta conversa: só recomeça depois de X horas; antes disso, quem responde é a equipe
    const horas = this.contas[ctx.conta]?.reiniciarAposHoras ?? 24;
    if (st.modo === 'fim' && relogio.agora() - (st.fimEm ?? 0) < horas * 3600 * SEG) {
      if (st.status === 'pending') await this.cw.status(ctx.conta, ctx.conversa, 'open');
      return;
    }
    return this.iniciar(ctx);
  }

  iniciar(ctx) {
    this.cancelarEsperas(ctx);
    this.interromper.delete(ctx.chave);
    // contas.json "fluxoPorCaixa": { "<id da caixa>": "fluxo" } -> o número daquela caixa começa direto noutro fluxo da conta
    const daCaixa = this.contas[ctx.conta]?.fluxoPorCaixa?.[String(ctx.st.caixa)];
    const nome = daCaixa && this.fluxosDaConta(ctx.conta).includes(daCaixa) ? daCaixa : null;
    ctx.fluxo = nome ? this.fluxos[nome] : this.fluxoDa(ctx.conta);
    Object.assign(ctx.st, { modo: 'bot', no: null, espera: null, vars: {}, responderRestantes: 0, avisados: [], fluxoAtual: nome === this.contas[ctx.conta].fluxo ? null : nome });
    return this.executar(ctx, ctx.fluxo.inicio);
  }

  // disparo manual: a equipe põe uma etiqueta na conversa e o robô roda o fluxo ligado a ela (contas.json "gatilhos":
  // { "nome da etiqueta": "fluxo" }, o fluxo precisa estar em outrosFluxos). A etiqueta sai logo depois, pra poder usar de novo.
  async gatilhoEtiqueta(ctx, antes) {
    const gatilhos = this.contas[ctx.conta]?.gatilhos;
    if (!gatilhos) return;
    const agora = ctx.st.etiquetasConversa ?? [];
    const igual = (a, b) => normalizar(a) === normalizar(b);
    for (const [etiqueta, nome] of Object.entries(gatilhos)) {
      if (!agora.some((e) => igual(e, etiqueta)) || antes.some((e) => igual(e, etiqueta))) continue;
      if (!this.fluxosDaConta(ctx.conta).includes(nome)) { this.log(`[aviso] ${ctx.chave}: etiqueta "${etiqueta}" aponta pro fluxo ${nome}, que não está nesta conta`); continue; }
      const resto = agora.filter((e) => !igual(e, etiqueta));
      await this.cw.definirEtiquetas(ctx.conta, ctx.conversa, resto).catch((e) => this.log(`[aviso] ${ctx.chave}: não tirou a etiqueta ${etiqueta}: ${e.message}`));
      ctx.st.etiquetasConversa = resto;
      if (!ctx.st.para && !ctx.st.caixa) { this.log(`[aviso] ${ctx.chave}: etiqueta ${etiqueta} numa conversa sem número`); return; }
      this.cancelarEsperas(ctx);
      this.interromper.delete(ctx.chave);
      ctx.fluxo = this.fluxos[nome];
      Object.assign(ctx.st, { modo: 'bot', no: null, espera: null, vars: {}, responderRestantes: 0, avisados: [], fluxoAtual: nome === this.contas[ctx.conta].fluxo ? null : nome });
      this.log(`[gatilho] ${ctx.chave}: etiqueta "${etiqueta}" iniciou o fluxo ${nome}`);
      return this.executar(ctx, ctx.fluxo.inicio);
    }
  }

  async comando(ctx, texto) {
    const cmd = normalizar(texto.split(/\s/)[0]);
    if (!texto.startsWith('#')) return;
    if (cmd === 'robo') {
      await this.cw.status(ctx.conta, ctx.conversa, 'pending');
      ctx.st.status = 'pending';
      return this.iniciar(ctx);
    }
    if (cmd === 'parar') {
      this.cancelarEsperas(ctx);
      Object.assign(ctx.st, { modo: 'humano', no: null, espera: null });
    }
  }

  async statusMudou(ctx, status) {
    if (status !== 'resolved') return;
    // foi o próprio robô (Controle de atendimento "Resolvidos"): o fluxo continua
    if (ctx.st.robotResolveu) { delete ctx.st.robotResolveu; return; }
    this.cancelarEsperas(ctx);
    Object.assign(ctx.st, { modo: null, no: null, espera: null });
  }

  // ---------- execução ----------

  saida(ctx, no, tipo) {
    return ctx.fluxo.saidasDe(no.id).find((s) => s.tipo === tipo)?.para ?? null;
  }

  interrompido(ctx) {
    return this.interromper.has(ctx.chave) || ctx.st.modo !== 'bot';
  }

  async executar(ctx, id) {
    const { st } = ctx;
    for (let passos = 0; id; passos++) {
      if (passos > 300) throw new Error(`fluxo em loop perto do bloco ${id}`);
      const no = ctx.fluxo.nos.get(String(id));
      if (!no) throw new Error(`bloco ${id} não existe`);
      Object.assign(st, { no: no.id, modo: 'bot' });

      switch (no.tipo) {
        case 'start':
          id = this.saida(ctx, no, 'sempre');
          break;
        case 'message':
          for (const a of no.acoes) {
            await this.acaoMensagem(ctx, a);
            if (this.interrompido(ctx)) return;
          }
          id = this.saida(ctx, no, 'sempre');
          break;
        case 'tags':
          await this.blocoEtiquetas(ctx, no);
          id = this.saida(ctx, no, 'sempre');
          break;
        case 'manipulator':
          this.blocoManipulador(ctx, no);
          id = this.saida(ctx, no, 'sempre');
          break;
        case 'condition': {
          const cfg = no.acoes.find((a) => a.tipo === 'evaluate_condition')?.cfg;
          id = this.saida(ctx, no, avaliar(cfg, this.ambiente(ctx)) ? 'sucesso' : 'falha');
          break;
        }
        case 'wait_response':
          return this.esperarResposta(ctx, no);
        case 'smart_interval':
          if (this.intervalo(ctx, no) === 'esperando') return;
          id = this.saida(ctx, no, 'sempre');
          break;
        case 'template': {
          const r = await this.blocoTemplate(ctx, no);
          if (r === 'esperando') return;
          id = r;
          break;
        }
        case 'chat_controller':
          await this.blocoStatus(ctx, no);
          id = this.saida(ctx, no, 'sempre');
          break;
        case 'department':
          await this.blocoDepartamento(ctx, no);
          id = this.saida(ctx, no, 'sempre');
          break;
        case 'distributor':
          id = this.blocoDistribuidor(ctx, no);
          break;
        case 'notification':
          await this.blocoNotificacao(ctx, no);
          id = this.saida(ctx, no, 'sempre');
          break;
        case 'connection_flow': {
          // começa outro fluxo da mesma conta; a execução atual termina (bloco sem saída)
          const alvoId = no.acoes.find((a) => a.tipo === 'execute_flow')?.cfg?.target_flow_id;
          const nome = this.fluxosDaConta(ctx.conta).find((n) => String(this.fluxos[n].id) === String(alvoId) || n === String(alvoId));
          if (!nome) {
            this.log(`[aviso] ${ctx.chave}: Conexão de fluxo para ${alvoId}, que não está nesta conta`);
            await this.cw.nota(ctx.conta, ctx.conversa, `⚠️ Robô: a Conexão de fluxo aponta pro fluxo ${alvoId}, que não está ligado nesta conta. O fluxo parou aqui.`);
            id = null;
            break;
          }
          this.cancelarEsperas(ctx);
          ctx.fluxo = this.fluxos[nome];
          Object.assign(st, { fluxoAtual: nome === this.contas[ctx.conta].fluxo ? null : nome, vars: {} });
          id = ctx.fluxo.inicio;
          break;
        }
        case 'ai':
          id = await this.blocoIA(ctx, no);
          if (id === false) return;
          break;
        case 'carousel': {
          const r = await this.enviarCarrossel(ctx, no);
          if (r === 'esperando' || this.interrompido(ctx)) return;
          id = this.saida(ctx, no, 'carousel_fallback');
          break;
        }
        case 'interactive_menu':
        case 'menu': {
          const r = await this.enviarMenu(ctx, no);
          if (r === 'esperando' || this.interrompido(ctx)) return;
          id = this.saida(ctx, no, 'sempre');
          break;
        }
        default:
          id = await this.naoSuportado(ctx, no);
          if (id === false) return;
      }
      if (this.interrompido(ctx)) return;
    }
    return this.terminar(ctx);
  }

  async terminar(ctx) {
    Object.assign(ctx.st, { modo: 'fim', no: null, espera: null, fimEm: relogio.agora() });
    if (this.contas[ctx.conta]?.aoTerminar === 'abrir' && ctx.st.status === 'pending') {
      await this.cw.status(ctx.conta, ctx.conversa, 'open');
      ctx.st.status = 'open';
    }
  }

  async naoSuportado(ctx, no) {
    const nome = NOMES_BLOCO[no.tipo] ?? no.tipo;
    const saidas = ctx.fluxo.saidasDe(no.id);
    const segue = saidas.find((s) => s.tipo === 'sempre')?.para ?? (saidas.length === 1 ? saidas[0].para : null);
    this.log(`[aviso] ${ctx.chave}: bloco "${no.tipo}" (${no.id}) ainda não suportado`);
    const avisados = (ctx.st.avisados ??= []);
    if (!avisados.includes(no.tipo)) {
      avisados.push(no.tipo);
      await this.cw.nota(ctx.conta, ctx.conversa,
        `⚠️ Robô: o bloco "${nome}" ainda não roda na plataforma. ${segue ? 'O fluxo seguiu adiante.' : 'O fluxo parou aqui, a conversa ficou com a equipe.'}`);
    }
    if (segue) return segue;
    this.cancelarEsperas(ctx);
    Object.assign(ctx.st, { modo: 'humano', no: null, espera: null });
    await this.cw.status(ctx.conta, ctx.conversa, 'open');
    ctx.st.status = 'open';
    return false;
  }

  alvo(ctx) {
    const { st } = ctx;
    return { conta: ctx.conta, conversa: ctx.conversa, caixa: st.caixa, para: st.para, ultimoWamid: st.ultimoWamid, ultimoMsgId: st.ultimoMsgId };
  }

  escala(ctx) {
    return this.contas[ctx.conta]?.escalaAtraso ?? Number(process.env.ESCALA_ATRASO ?? 1);
  }

  async pausa(ctx, segundos) {
    const ms = Math.max(0, segundos) * SEG * this.escala(ctx);
    if (ms > 0) await this.dormir(ms);
  }

  // "digitando..." por N segundos (a Meta mostra por até 25s: renova a cada 20s)
  async digitar(ctx, segundos) {
    let resta = Math.max(0, Number(segundos) || 0);
    while (resta > 0 && !this.interrompido(ctx)) {
      await this.canal.digitando(this.alvo(ctx));
      const agora = Math.min(resta, 20);
      await this.pausa(ctx, agora);
      resta -= agora;
    }
  }

  contexto(ctx) {
    if (!(ctx.st.responderRestantes > 0)) return false;
    ctx.st.responderRestantes -= 1;
    return true;
  }

  async enviarTexto(ctx, texto, digitar = 0) {
    const t = this.formatar(ctx, texto);
    if (!t.trim()) return;
    await this.digitar(ctx, digitar);
    if (this.interrompido(ctx)) return;
    await this.canal.texto(this.alvo(ctx), t, { contexto: this.contexto(ctx) });
    this.lembrarConversa(ctx, 'robo', t);
  }

  // últimas mensagens da conversa (contexto do bloco de IA)
  lembrarConversa(ctx, quem, texto) {
    if (!texto) return;
    ctx.st.hist = [...(ctx.st.hist ?? []).slice(-11), { quem, texto: [...texto].slice(0, 500).join('') }];
  }

  async enviarMidia(ctx, m, digitar = 0) {
    if (!m.url) return this.log(`[aviso] ${ctx.chave}: mídia sem endereço, pulada`);
    await this.digitar(ctx, digitar);
    if (this.interrompido(ctx)) return;
    try {
      await this.canal.midia(this.alvo(ctx), { ...m, url: this.formatar(ctx, m.url), legenda: m.legenda ? this.formatar(ctx, m.legenda) : undefined, contexto: this.contexto(ctx) });
    } catch (e) {
      this.log(`[erro] ${ctx.chave}: mídia ${m.url}: ${e.message}`);
      await this.cw.nota(ctx.conta, ctx.conversa, `⚠️ Robô: não consegui enviar um arquivo (${m.nome ?? m.url}). ${e.message}`).catch(() => {});
    }
  }

  async acaoMensagem(ctx, { tipo, cfg }) {
    const espera = cfg.typing_delay_seconds ?? 0;
    switch (tipo) {
      case 'send_message': {
        const texto = cfg.message_text ?? cfg.message ?? cfg.content ?? cfg.text ?? '';
        const url = cfg.media_url ?? cfg.media_file_info?.url;
        if (url && cfg.media_type && cfg.media_type !== 'text') {
          return this.enviarMidia(ctx, { tipo: cfg.media_type, url, legenda: cfg.caption ?? texto, nome: cfg.media_file_info?.filename }, espera);
        }
        return this.enviarTexto(ctx, texto, espera);
      }
      case 'send_multi_media': {
        const url = cfg.media_source === 'url' ? cfg.media_url : (cfg.media_file_info?.direct_url ?? cfg.media_file_info?.url ?? cfg.media_url);
        return this.enviarMidia(ctx, {
          tipo: cfg.media_type ?? 'image', url, nome: cfg.filename ?? cfg.media_file_info?.filename,
          tipoConteudo: cfg.content_type ?? cfg.media_file_info?.content_type, voz: cfg.media_type === 'audio' && !!cfg.audio_forward,
        }, espera);
      }
      case 'delay_between_messages': {
        const min = cfg.delay_min_seconds ?? cfg.delay_seconds ?? 0;
        const max = Math.max(min, cfg.delay_max_seconds ?? cfg.delay_seconds ?? min);
        await this.pausa(ctx, min + Math.random() * (max - min));
        if (cfg.message_text) await this.enviarTexto(ctx, cfg.message_text, espera);
        return;
      }
      case 'send_file':
        return this.enviarMidia(ctx, { tipo: 'document', url: cfg.file_url ?? cfg.media_file_info?.url, nome: cfg.file_name ?? cfg.media_file_info?.filename }, espera);
      case 'send_sticker':
        return this.enviarMidia(ctx, { tipo: 'sticker', url: cfg.sticker_url ?? cfg.media_file_info?.url, nome: cfg.sticker_name, tipoConteudo: 'image/webp' }, espera);
      case 'send_contact':
        await this.digitar(ctx, espera);
        return this.canal.contato(this.alvo(ctx), {
          nome: this.formatar(ctx, cfg.contact_name), telefone: this.formatar(ctx, cfg.contact_phone),
          empresa: cfg.organization, email: cfg.email, url: cfg.url,
        });
      default:
        this.log(`[aviso] ${ctx.chave}: ação "${tipo}" ignorada no bloco de mensagem`);
    }
  }

  // ---------- Aguarda Resposta ----------

  async esperarResposta(ctx, no) {
    const i = no.acoes.findIndex((a) => a.tipo === 'wait_for_response');
    const antes = i < 0 ? no.acoes.filter((a) => a.tipo !== 'save_user_data') : no.acoes.slice(0, i);
    for (const a of antes) {
      if (a.tipo === 'send_message') await this.enviarTexto(ctx, a.cfg.message ?? a.cfg.message_text ?? a.cfg.content ?? '', a.cfg.typing_delay_seconds ?? 0);
      else if (a.tipo !== 'save_user_data') await this.acaoMensagem(ctx, a);
      if (this.interrompido(ctx)) return;
    }
    const cfg = i < 0 ? { wait_indefinitely: true } : no.acoes[i].cfg;
    const token = randomUUID();
    ctx.st.espera = { no: no.id, tipo: 'resposta', token, buffer: [] };
    if (!cfg.wait_indefinitely && Number(cfg.timeout_value) > 0) {
      this.db.agendar(ctx.chave, 'g_tempo', relogio.agora() + Number(cfg.timeout_value) * (UNIDADE[cfg.timeout_unit] ?? UNIDADE.minutes), { no: no.id, token });
    }
  }

  async responder(ctx, recebida) {
    const { st, fluxo } = ctx;
    const no = fluxo.nos.get(st.espera.no);
    if (!no) { st.espera = null; return this.iniciar(ctx); }
    if (st.espera.tipo === 'intervalo') return; // fluxo pausado: a mensagem fica pra equipe ver, o fluxo segue na hora marcada
    if (st.espera.tipo === 'template') return this.respostaTemplate(ctx, no, recebida);
    if (st.espera.tipo === 'carrossel') return this.respostaCarrossel(ctx, no, recebida);

    if (st.espera.tipo === 'resposta') {
      const cfg = no.acoes.find((a) => a.tipo === 'wait_for_response')?.cfg ?? {};
      if (cfg.buffer_enabled && Number(cfg.buffer_value) > 0) {
        st.espera.buffer.push(recebida);
        this.db.cancelar(ctx.chave, ['g_tempo', 'g_buffer']);
        this.db.agendar(ctx.chave, 'g_buffer', relogio.agora() + Math.min(300, Number(cfg.buffer_value)) * SEG, { no: no.id, token: st.espera.token });
        return;
      }
      return this.concluirResposta(ctx, no, [recebida]);
    }
    return this.respostaMenu(ctx, no, recebida);
  }

  async concluirResposta(ctx, no, recebidas) {
    const { st } = ctx;
    this.db.cancelar(ctx.chave, ['g_tempo', 'g_buffer']);
    st.espera = null;
    const cfg = no.acoes.find((a) => a.tipo === 'wait_for_response')?.cfg ?? {};
    const texto = recebidas.map((r) => r.texto || r.anexo?.url || '').filter(Boolean).join('\n');
    const tipo = recebidas.length === 1 && recebidas[0].anexo && !recebidas[0].texto ? recebidas[0].anexo.tipo : 'text';
    // mensagens juntadas pela espera: a IA lê todas (texto + anexos), não só a última que chegou
    if (recebidas.length > 1) st.ultimaMensagem = recebidas.map((r) => [r.texto, r.anexo?.url].filter(Boolean).join('\n')).filter(Boolean).join('\n');

    if (cfg.react_to_lead_check_enabled) await this.canal.reagir(this.alvo(ctx), cfg.react_to_lead_reaction_emoji || '✅');
    if (cfg.reply_to_lead_enabled) st.responderRestantes = Number(cfg.reply_to_lead_next_messages_count) || 1;

    for (const a of no.acoes) {
      if (a.tipo === 'save_user_data' && (texto || a.cfg.save_empty !== false)) this.salvarCampo(ctx, a.cfg.field_name, texto, tipo);
    }
    const prox = this.saida(ctx, no, 'resposta') ?? this.saida(ctx, no, 'sempre');
    return prox ? this.executar(ctx, prox) : this.terminar(ctx);
  }

  // ---------- Menu ----------

  async enviarMenu(ctx, no) {
    const a = no.acoes.find((x) => x.tipo === 'send_interactive_menu' || x.tipo === 'send_option_list');
    const cfg = a.cfg;
    const tipo = cfg.menuType ?? 'list';
    const texto = this.formatar(ctx, [no.tipo === 'menu' && cfg.title ? `*${cfg.title}*` : '', cfg.message ?? ''].filter(Boolean).join('\n\n'));
    await this.digitar(ctx, cfg.typing_delay_seconds ?? 0);
    if (this.interrompido(ctx)) return;

    if (tipo === 'url' || tipo === 'call') {
      await this.canal.menu(this.alvo(ctx), {
        tipo, texto, rodape: this.formatar(ctx, cfg.footerText ?? ''),
        url: this.formatar(ctx, cfg.url ?? cfg.buttonUrl ?? cfg.link ?? ''), telefone: cfg.phoneNumber ?? cfg.phone ?? cfg.phone_number ?? '',
        rotuloLink: cfg.buttonText ?? cfg.buttonLabel ?? cfg.urlButtonText ?? (tipo === 'call' ? 'Ligar' : 'Abrir'),
      });
      return 'seguiu';
    }

    const opcoes = (cfg.options ?? []).map((o) => ({ ...o, title: this.formatar(ctx, o.title), description: this.formatar(ctx, o.description ?? '') }));
    const itens = await this.canal.menu(this.alvo(ctx), {
      tipo, texto, rodape: this.formatar(ctx, cfg.footerText ?? ''), rotulo: this.formatar(ctx, cfg.buttonLabel ?? ''), opcoes,
    });
    const token = randomUUID();
    ctx.st.espera = {
      no: no.id, tipo: no.tipo === 'menu' ? 'legado' : 'menu', token,
      itens: (itens ?? []).map((i) => ({ id: i.id, titulo: i.titulo, original: i.original })),
    };
    const temTempo = no.tipo === 'menu' ? this.saida(ctx, no, 'tempo') : this.saida(ctx, no, 'tempoMenu');
    if (temTempo) {
      const v = Number(cfg.timeout_value) || 0;
      const ms = v > 0 ? v * (UNIDADE[cfg.timeout_unit] ?? UNIDADE.days) : MENU_PADRAO;
      this.db.agendar(ctx.chave, 'g_tempo', relogio.agora() + ms, { no: no.id, token });
    }
    return 'esperando';
  }

  escolherOpcao(itens, texto) {
    const t = normalizar(texto);
    if (!t) return null;
    const achou = itens.find((i) => i.id === texto || normalizar(i.titulo) === t || normalizar(i.original) === t
      || normalizar(i.titulo.replace(/…$/, '')) === t);
    if (achou) return achou;
    const n = t.match(/^(\d{1,2})$/)?.[1];
    return n && itens[Number(n) - 1] ? itens[Number(n) - 1] : null;
  }

  async respostaMenu(ctx, no, recebida) {
    const { st } = ctx;
    const cfg = no.acoes.find((x) => x.tipo === 'send_interactive_menu' || x.tipo === 'send_option_list').cfg;
    const texto = recebida.texto || recebida.anexo?.url || '';
    const saidas = ctx.fluxo.saidasDe(no.id);
    let opcao = this.escolherOpcao(st.espera.itens ?? [], recebida.texto);
    // menu inteligente: escreveu (ou falou, já transcrito) em vez de tocar na opção -> a IA entende qual opção é
    if (!opcao && st.espera.tipo !== 'legado' && recebida.texto) opcao = await this.iaOpcao(ctx, st.espera.itens ?? [], recebida.texto, cfg.message);
    let prox = null;

    if (st.espera.tipo === 'legado') {
      const alvo = normalizar(opcao?.original ?? texto);
      prox = saidas.find((s) => s.tipo === 'igual' && normalizar(s.cfg.value ?? s.cfg.response) === alvo)?.para
        ?? saidas.find((s) => s.tipo === 'contem' && alvo.includes(normalizar(s.cfg.value ?? s.cfg.response)))?.para
        ?? saidas.find((s) => s.tipo === 'tempo')?.para;
    } else if (opcao) {
      const idx = (cfg.options ?? []).findIndex((o) => String(o.id) === opcao.id);
      prox = saidas.find((s) => s.tipo === 'opcao' && String(s.cfg.option_id) === opcao.id)?.para
        ?? saidas.find((s) => s.tipo === 'opcao' && s.cfg.option_index === idx)?.para
        ?? saidas.find((s) => s.tipo === 'opcao' && normalizar(s.cfg.option_title) === normalizar(opcao.original))?.para;
    } else {
      prox = this.saida(ctx, no, 'outro');
    }

    if (!prox) {
      // resposta fora das opções e o menu não tem saída "outra resposta": manda o menu de novo uma vez
      if (!st.espera.reenviou) {
        this.db.cancelar(ctx.chave, ['g_tempo']);
        await this.enviarTexto(ctx, 'Não entendi 🤔 Escolhe uma das opções abaixo:');
        if ((await this.enviarMenu(ctx, no)) === 'esperando') st.espera.reenviou = true;
      }
      return;
    }

    this.db.cancelar(ctx.chave, ['g_tempo']);
    st.espera = null;
    const valor = opcao ? opcao.original : texto;
    for (const a of no.acoes) {
      if (a.tipo === 'save_user_data' && (valor || a.cfg.save_empty !== false)) {
        this.salvarCampo(ctx, a.cfg.field_name, valor, opcao || !recebida.anexo ? 'text' : recebida.anexo.tipo);
      }
    }
    return this.executar(ctx, prox);
  }

  // ---------- IA ----------

  // IA escolhe entre as opções de um menu/carrossel; null = nenhuma combina (segue o "Não entendi" de sempre)
  async iaOpcao(ctx, itens, texto, pergunta = '') {
    if (!this.ia?.ativa || !itens.length) return null;
    const r = await this.ia.escolher(ctx.conta, {
      sistema: pergunta ? `A última pergunta mandada ao cliente foi: "${this.formatar(ctx, pergunta)}"` : '',
      mensagem: texto, historico: ctx.st.hist,
      opcoes: itens.map((i, n) => ({ chave: `op${n + 1}`, descricao: i.original || i.titulo })),
      reserva: 'nenhuma',
    });
    const n = Number(r?.chave?.match(/^op(\d+)$/)?.[1]);
    if (!n) return null;
    this.log(`[ia] ${ctx.chave}: "${texto.slice(0, 40)}" -> opção ${n}`);
    return itens[n - 1] ?? null;
  }

  // Bloco IA da Leona (ai_call): entende a mensagem, escolhe a saída por intenção e/ou responde o cliente
  async blocoIA(ctx, no) {
    const cfg = no.acoes.find((a) => a.tipo === 'ai_call')?.cfg ?? {};
    const saidas = ctx.fluxo.saidasDe(no.id);
    const porChave = (k) => saidas.find((s) => s.tipo === 'ia' && s.cfg.output_key === k)?.para;
    const reserva = cfg.fallback_output_key || null;
    // sem IA (ou falhou) e sem saída reserva: passa pra equipe, igual bloco não suportado
    const daReserva = async () => (reserva && porChave(reserva)) ?? this.saida(ctx, no, 'sempre') ?? this.naoSuportado(ctx, no);
    const mensagem = this.formatar(ctx, cfg.user_message || '{last_message}');
    const imagem = Boolean(cfg.understand_image || cfg.understand_receipt);
    const historico = cfg.maintain_context ? (ctx.st.hist ?? []).slice(-(Number(cfg.context_interactions) || 5) * 2) : [];
    const sistema = this.formatar(ctx, cfg.system_prompt ?? '');
    const guardar = (nome, valor) => { if (nome) (ctx.st.vars ??= {})[nome] = valor; };

    // saídas: as condições do bloco + chaves que só existem nas ligações
    const opcoes = (cfg.output_conditions ?? []).map((o) => ({ chave: o.output_key, descricao: o.prompt }));
    for (const s of saidas) if (s.tipo === 'ia' && s.cfg.output_key && !opcoes.some((o) => o.chave === s.cfg.output_key) && s.cfg.output_key !== reserva) opcoes.push({ chave: s.cfg.output_key, descricao: s.cfg.output_key.replace(/_/g, ' ') });

    if (!this.ia?.ativa) {
      guardar(cfg.fail_reason_variable, 'ia desligada');
      return daReserva();
    }

    let chave = null;
    let resposta = '';
    if (opcoes.length) {
      const r = await this.ia.escolher(ctx.conta, { sistema, mensagem, opcoes, reserva, historico, comResposta: Boolean(cfg.auto_send_response), imagem });
      if (!r) { guardar(cfg.fail_reason_variable, 'falha ou limite da IA'); return daReserva(); }
      ({ chave, resposta } = r);
      guardar(cfg.response_variable, resposta || chave);
    } else {
      resposta = (await this.ia.responder(ctx.conta, { sistema, mensagem, historico, imagem })) ?? '';
      if (!resposta) { guardar(cfg.fail_reason_variable, 'falha ou limite da IA'); return daReserva(); }
      guardar(cfg.response_variable, resposta);
    }
    this.log(`[ia] ${ctx.chave}: bloco ${no.id} -> ${chave ?? 'resposta'}`);
    if (cfg.auto_send_response && resposta) await this.enviarTexto(ctx, resposta, 1);
    return (chave && porChave(chave)) ?? (await daReserva());
  }

  // ---------- Carrossel ----------
  // Por QR não existe carrossel: cada card vira imagem com legenda e no fim uma escolha (enquete) com os botões.
  // Botões iguais que levam pro mesmo lugar ("Outras categorias") viram uma opção só.

  async enviarCarrossel(ctx, no) {
    const cfg = no.acoes.find((a) => a.tipo === 'send_carousel')?.cfg ?? {};
    const saidas = ctx.fluxo.saidasDe(no.id);
    const destino = (idBotao) => saidas.find((s) => s.tipo === 'carousel_button' && String(s.cfg.button_id) === String(idBotao))?.para ?? null;
    if (cfg.text) await this.enviarTexto(ctx, cfg.text, (cfg.delay ?? 0) / 1000);
    if (this.interrompido(ctx)) return;

    const cards = cfg.carousel ?? [];
    const quantos = {};
    for (const c of cards) for (const b of c.buttons ?? []) quantos[b.text] = (quantos[b.text] ?? 0) + 1;
    const opcoes = [];
    const vistos = new Set();
    for (const card of cards) {
      const texto = this.formatar(ctx, card.text ?? '');
      const url = card.media_kind === 'video' ? card.video : card.media_kind === 'document' ? card.document : card.image;
      if (url) await this.enviarMidia(ctx, { tipo: card.media_kind === 'video' ? 'video' : card.media_kind === 'document' ? 'document' : 'image', url, legenda: texto, nome: card.filename || undefined });
      else if (texto) await this.enviarTexto(ctx, texto);
      if (this.interrompido(ctx)) return;
      const titulo = (texto.split('\n')[0] ?? '').replace(/[*_~]/g, '').trim();
      for (const b of card.buttons ?? []) {
        if (b.type && b.type !== 'REPLY') continue;
        const para = destino(b.id);
        const repetido = quantos[b.text] > 1;
        const chaveVisto = `${b.text}>${para}`;
        // mesmo texto e mesmo destino em vários cards (ex.: "Outras categorias") = uma opção só
        if (repetido && para && vistos.has(chaveVisto)) continue;
        const iguaisMesmoDestino = repetido && cards.every((c) => (c.buttons ?? []).filter((x) => x.text === b.text).every((x) => destino(x.id) === para));
        vistos.add(chaveVisto);
        const rotulo = repetido && !iguaisMesmoDestino ? `${b.text.replace(/^[^\p{L}\p{N}]+/u, '').trim()}: ${titulo}` : b.text;
        opcoes.push({ id: String(b.id), title: rotulo, description: '', para });
      }
    }
    if (!opcoes.length) return 'seguiu';
    const usadas = opcoes.slice(0, 10);
    if (opcoes.length > 10) this.log(`[aviso] ${ctx.chave}: carrossel ${no.id} com ${opcoes.length} botões, só os 10 primeiros viram opção`);
    const itens = await this.canal.menu(this.alvo(ctx), { tipo: 'list', texto: 'Qual você escolhe? 👇', rodape: '', rotulo: 'Ver opções', opcoes: usadas });
    ctx.st.espera = {
      no: no.id, tipo: 'carrossel', token: randomUUID(),
      itens: (itens ?? []).map((i) => ({ id: i.id, titulo: i.titulo, original: i.original })),
      destinos: Object.fromEntries(usadas.map((o) => [o.id, o.para])),
    };
    return 'esperando';
  }

  async respostaCarrossel(ctx, no, recebida) {
    const { st } = ctx;
    let opcao = this.escolherOpcao(st.espera.itens ?? [], recebida.texto);
    if (!opcao && recebida.texto) opcao = await this.iaOpcao(ctx, st.espera.itens ?? [], recebida.texto, 'Qual destes você escolhe?');
    const prox = (opcao && st.espera.destinos?.[opcao.id]) || this.saida(ctx, no, 'carousel_fallback');
    if (!prox) {
      if (!st.espera.reenviou) {
        st.espera.reenviou = true;
        await this.enviarTexto(ctx, 'Não entendi 🤔 Toca numa das opções acima, ou me fala qual você quer.');
      }
      return;
    }
    st.espera = null;
    return this.executar(ctx, prox);
  }

  // ---------- Etiquetas, campos e variáveis ----------

  contatoDados(ctx) {
    const id = ctx.st.contato?.id ?? `conv${ctx.conversa}`;
    return (this.db.dados.contatos[`${ctx.conta}:${id}`] ??= { campos: {}, tipos: {}, etiquetas: [] });
  }

  async blocoEtiquetas(ctx, no) {
    const c = this.contatoDados(ctx);
    for (const { tipo, cfg } of no.acoes) {
      const nomes = (cfg.tags ?? []).map((t) => (typeof t === 'string' ? t : t?.name ?? t?.title)).filter(Boolean);
      if (!nomes.length) continue;
      const tirar = tipo === 'remove_tags' || cfg.action === 'remove';
      const atuais = await this.cw.etiquetas(ctx.conta, ctx.conversa).catch(() => ctx.st.etiquetasConversa ?? []);
      const baixa = nomes.map((n) => n.toLowerCase());
      const novas = tirar ? atuais.filter((e) => !baixa.includes(e.toLowerCase())) : [...new Set([...atuais, ...nomes])];
      if (novas.length !== atuais.length || novas.some((e) => !atuais.includes(e))) await this.cw.definirEtiquetas(ctx.conta, ctx.conversa, novas);
      ctx.st.etiquetasConversa = novas;
      c.etiquetas = tirar ? c.etiquetas.filter((e) => !baixa.includes(e.toLowerCase())) : [...new Set([...c.etiquetas, ...nomes])];
    }
  }

  salvarCampo(ctx, nome, valor, tipo = 'text') {
    if (!nome) return;
    const c = this.contatoDados(ctx);
    c.campos[nome] = valor ?? '';
    c.tipos[nome] = tipo;
    if (nome === 'first_name' && ctx.st.contato) ctx.st.contato.primeiroNome = valor;
    ctx.sujo = true;
  }

  blocoManipulador(ctx, no) {
    const a = no.acoes[0];
    if (!a) return;
    const c = this.contatoDados(ctx);
    if (a.tipo === 'set_created_at') {
      c.criadoEm = this.formatar(ctx, a.cfg.value);
      ctx.sujo = true;
      return;
    }
    if (a.tipo !== 'set_contact_custom_field') return;
    const { field_name: campo, operation: op = 'set_value', value_type: vt = 'text' } = a.cfg;
    const valor = this.formatar(ctx, a.cfg.value ?? '');
    if (op === 'set_value') return this.salvarCampo(ctx, campo, vt === 'number' ? fmtNum(numero(valor)) : valor, vt === 'number' ? 'number' : 'text');
    const atual = numero(c.campos[campo]);
    const x = numero(valor);
    const base = Number.isNaN(atual) ? 0 : atual;
    const n = Number.isNaN(x) ? 0 : x;
    const r = { add: base + n, subtract: base - n, multiply: base * n, divide: n === 0 ? base : base / n }[op] ?? base;
    this.salvarCampo(ctx, campo, fmtNum(r), 'number');
  }

  campo(ctx, nome) {
    const c = this.contatoDados(ctx);
    return { valor: c.campos[nome] ?? '', tipo: c.tipos[nome] };
  }

  global(ctx, nome) {
    return this.db.dados.globais[ctx.conta]?.[nome] ?? this.contas[ctx.conta]?.globais?.[nome] ?? '';
  }

  sistema(ctx, chave) {
    const ct = ctx.st.contato ?? {};
    const nome = (ct.nome ?? '').trim();
    let primeiro = this.contatoDados(ctx).campos.first_name || nome.split(/\s+/)[0] || '';
    if (/^\+?[\d\s()-]+$/.test(primeiro)) primeiro = ''; // sem nome no WhatsApp: o contato fica com o telefone; não cumprimenta pelo número
    const k = normalizar(chave).replace(/ /g, '_');
    const mapa = {
      first_name: primeiro, primeiro_nome: primeiro, last_name: nome.split(/\s+/).slice(1).join(' '),
      name: nome, nome, full_name: nome, nome_completo: nome,
      phone_number: (ct.telefone ?? '').replace(/\D/g, ''), phone: (ct.telefone ?? '').replace(/\D/g, ''), numero: (ct.telefone ?? '').replace(/\D/g, ''),
      email: ct.email ?? '',
      last_message: ctx.st.ultimaMensagem ?? '', last_user_message: ctx.st.ultimaMensagem ?? '',
      veio_de_anuncio: this.origem?.veio(ctx.conta, (ct.telefone ?? ctx.st.para ?? '').replace(/\D/g, '')) ? 'sim' : 'nao',
    };
    return mapa[k];
  }

  valor(ctx, chave) {
    const [ns, ...resto] = chave.split('.');
    const sub = resto.join('.');
    if (sub && (ns === 'customer' || ns === 'contact' || ns === 'contato')) return this.sistema(ctx, sub) ?? this.campo(ctx, sub).valor;
    if (sub && (ns === 'global' || ns === 'globals')) return this.global(ctx, sub);
    const c = this.contatoDados(ctx);
    if (chave in c.campos && chave !== 'first_name') return c.campos[chave];
    return this.sistema(ctx, chave) ?? ctx.st.vars?.[chave] ?? c.campos[chave] ?? '';
  }

  formatar(ctx, texto) {
    return (texto ?? '').toString().replace(/\{\{?\s*([\w.]+)\s*\}?\}/g, (_, k) => String(this.valor(ctx, k) ?? ''))
      .replace(/ +([!,.?])/g, '$1')
      .replace(/,([!?.])/g, '$1'); // "Oi, {primeiro_nome}!" sem nome vira "Oi!"
  }

  ambiente(ctx) {
    const { st } = ctx;
    const c = this.contatoDados(ctx);
    const atendimento = st.status === 'resolved' ? 'resolved' : st.status === 'open' && st.atendente ? 'in_progress' : 'waiting';
    return {
      agora: relogio.agora(),
      fuso: this.contas[ctx.conta]?.fuso ?? 'America/Sao_Paulo',
      etiquetas: [...new Set([...(st.etiquetasConversa ?? []), ...c.etiquetas])],
      janelaAberta: relogio.agora() - (st.ultimaEntrada ?? 0) < JANELA,
      atendimento,
      atendente: st.atendente,
      campo: (n) => this.campo(ctx, n),
      sistema: (n) => this.sistema(ctx, { Nome: 'name', 'Número': 'phone_number', Numero: 'phone_number', Email: 'email' }[n] ?? n) ?? '',
      global: (n) => this.global(ctx, n),
      resolver: (s) => this.formatar(ctx, s),
    };
  }

  // campos do contato -> atributos da conversa no Chatwoot (a equipe vê na lateral)
  async sincronizar(ctx) {
    if (!ctx.sujo) return;
    ctx.sujo = false;
    const c = this.contatoDados(ctx);
    await this.cw.atributosConversa(ctx.conta, ctx.conversa, { ...c.campos }).catch((e) => this.log(`[aviso] atributos ${ctx.chave}: ${e.message}`));
  }

  cancelarEsperas(ctx) {
    this.db.cancelar(ctx.chave, ['g_tempo', 'g_buffer', 'g_intervalo']);
  }

  // ---------- E2: Intervalo inteligente ----------

  // quando o fluxo volta a andar (timestamp); null = segue já
  fimIntervalo(ctx, cfg) {
    const agora = relogio.agora();
    const fuso = this.contas[ctx.conta]?.fuso ?? 'America/Sao_Paulo';
    const tipo = cfg.schedule_type ?? 'time';
    if (tipo === 'date') {
      const t = lerDataLocal(cfg.scheduled_date, fuso);
      if (Number.isNaN(t)) this.log(`[aviso] ${ctx.chave}: Intervalo com data inválida (${cfg.scheduled_date}), seguiu direto`);
      return Number.isNaN(t) ? null : t;
    }
    if (tipo === 'weekly') return proximaJanela(cfg.weekly_schedule ?? {}, agora, fuso);
    const v = Math.max(1, Number(cfg.interval_value) || 1);
    return agora + v * (UNIDADE[cfg.interval_unit] ?? UNIDADE.minutes);
  }

  intervalo(ctx, no) {
    const cfg = no.acoes.find((a) => a.tipo === 'smart_interval')?.cfg ?? {};
    const ate = this.fimIntervalo(ctx, cfg);
    if (ate == null || ate <= relogio.agora()) return 'seguiu';
    const token = randomUUID();
    ctx.st.espera = { no: no.id, tipo: 'intervalo', token, ate };
    this.db.agendar(ctx.chave, 'g_intervalo', ate, { no: no.id, token });
    return 'esperando';
  }

  // ---------- E2: Template (mensagem aprovada da Meta, sai mesmo fora da janela de 24h) ----------

  // o id do template na Leona vira nome + idioma da Meta pelo contas.json ("templates": {"<id>": {nome, idioma, botoes, texto}});
  // fluxo feito na plataforma pode trazer template_name + language direto no bloco
  templateDef(ctx, cfg) {
    const d = this.contas[ctx.conta]?.templates?.[String(cfg.whatsapp_template_id)]
      ?? (cfg.template_name ? { nome: cfg.template_name, idioma: cfg.language ?? cfg.template_language } : null);
    if (!d) return null;
    return { nome: d.nome ?? d.name, idioma: d.idioma ?? d.language ?? 'pt_BR', botoes: d.botoes ?? [], texto: d.texto ?? '', categoria: d.categoria };
  }

  async blocoTemplate(ctx, no) {
    const { st } = ctx;
    const cfg = no.acoes.find((a) => a.tipo === 'send_template')?.cfg ?? {};
    const saidas = ctx.fluxo.saidasDe(no.id);
    const falhou = async (motivo) => {
      this.log(`[aviso] ${ctx.chave}: template não saiu: ${motivo}`);
      await this.cw.nota(ctx.conta, ctx.conversa, `⚠️ Robô: o template não saiu (${motivo}).`).catch(() => {});
      return this.saida(ctx, no, 'tplFalha'); // sem saída de falha: o fluxo termina
    };

    const def = this.templateDef(ctx, cfg);
    if (!def?.nome) return falhou(`template ${cfg.whatsapp_template_id ?? ''} não cadastrado na conta`);
    if (cfg.order_details) return falhou('template de cobrança Pix ainda não roda (etapa de venda)');

    const mapas = [...(cfg.variable_mappings ?? [])].filter((m) => m?.placeholder != null)
      .sort((a, b) => (Number(a.placeholder) || 0) - (Number(b.placeholder) || 0));
    const pedidas = [...new Set([...(def.texto.matchAll(/\{\{\s*(\w+)\s*\}\}/g))].map((m) => m[1]))];
    const faltam = pedidas.filter((p) => !mapas.some((m) => String(m.placeholder) === p));
    if (faltam.length) return falhou(`variável {{${faltam.join('}}, {{')}}} sem valor`);

    const corpo = mapas.map((m) => ({ nome: /^\d+$/.test(String(m.placeholder)) ? undefined : String(m.placeholder), texto: paramMeta(this.formatar(ctx, m.leona_variable)) }));
    const h = cfg.header_variable_mapping;
    const cabecalho = h?.leona_variable ? paramMeta(this.formatar(ctx, h.leona_variable)) : undefined;
    const botoes = Object.entries(cfg.button_payloads ?? {}).filter(([, p]) => p)
      .map(([i, payload]) => ({ indice: Number(i), payload: String(payload), titulo: def.botoes[Number(i)] ?? '' }));
    const valores = Object.fromEntries(mapas.map((m, i) => [String(m.placeholder), corpo[i].texto]));
    const texto = def.texto ? def.texto.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => valores[k] ?? '') : '';

    try {
      await this.canal.template(this.alvo(ctx), { nome: def.nome, idioma: def.idioma, categoria: def.categoria, corpo, cabecalho, botoes, texto });
    } catch (e) {
      return falhou(e.message);
    }

    // com saídas de botão / outra resposta / tempo: arma o gatilho e espera; senão segue pela saída padrão
    if (!saidas.some((s) => ['tplBotao', 'tplOutro', 'tplTempo'].includes(s.tipo))) return this.saida(ctx, no, 'sempre');
    const token = randomUUID();
    st.espera = { no: no.id, tipo: 'template', token, botoes };
    const v = Number(cfg.timeout_value) > 0 ? Number(cfg.timeout_value) : 60;
    this.db.agendar(ctx.chave, 'g_tempo', relogio.agora() + v * (UNIDADE[cfg.timeout_unit] ?? UNIDADE.minutes), { no: no.id, token });
    return 'esperando';
  }

  // clique no botão rápido chega pelo Chatwoot como texto = título do botão (o payload se perde lá)
  async respostaTemplate(ctx, no, recebida) {
    const { st } = ctx;
    const t = normalizar(recebida.texto);
    const botao = t ? (st.espera.botoes ?? []).find((b) => (b.titulo && normalizar(b.titulo) === t) || normalizar(b.payload) === t) : null;
    const prox = (botao && ctx.fluxo.saidasDe(no.id).find((s) => s.tipo === 'tplBotao' && normalizar(s.cfg.button_id) === normalizar(botao.payload))?.para)
      ?? this.saida(ctx, no, 'tplOutro');
    this.db.cancelar(ctx.chave, ['g_tempo']);
    st.espera = null;
    if (prox) return this.executar(ctx, prox);
    // resposta sem caminho no fluxo: a equipe assume
    await this.terminar(ctx);
    if (st.status === 'pending') { await this.cw.status(ctx.conta, ctx.conversa, 'open'); st.status = 'open'; }
  }

  // ---------- E2: Controle de atendimento, Departamento, Distribuidor ----------

  async blocoStatus(ctx, no) {
    const nome = no.acoes.find((a) => a.tipo === 'change_chat_status')?.cfg?.chat_status;
    let status = STATUS[normalizar(nome).replace(/ /g, '_')];
    if (!status) return this.log(`[aviso] ${ctx.chave}: Controle de atendimento com status desconhecido (${nome})`);
    // "Aguardando" na Leona = fila esperando atendente. No Chatwoot "pending" é a fila do ROBÔ (a equipe não vê na aba
    // principal): se o bloco encerra o fluxo (entrega pra equipe), vira "open" sem atendente, que é a fila da equipe.
    if (status === 'pending' && !this.saida(ctx, no, 'sempre')) status = 'open';
    if (status === ctx.st.status) return;
    if (status === 'resolved') ctx.st.robotResolveu = true;
    try {
      await this.cw.status(ctx.conta, ctx.conversa, status);
      ctx.st.status = status;
    } catch (e) {
      delete ctx.st.robotResolveu;
      throw e;
    }
  }

  // Departamento da Leona = equipe (team) do Chatwoot. contas.json "departamentos": {"<id ou nome na Leona>": <id da equipe>}
  async blocoDepartamento(ctx, no) {
    const cfg = no.acoes.find((a) => a.tipo === 'set_department')?.cfg ?? {};
    const nome = cfg.department_name ?? '';
    const mapa = this.contas[ctx.conta]?.departamentos ?? {};
    let equipe = mapa[String(cfg.department_id)] ?? Object.entries(mapa).find(([k]) => nome && normalizar(k) === normalizar(nome))?.[1];
    if (equipe == null && nome) {
      equipe = (await this.cw.equipes(ctx.conta).catch(() => [])).find((e) => normalizar(e.name) === normalizar(nome))?.id;
    }
    ctx.st.departamento = nome || String(cfg.department_id ?? '');
    if (equipe == null) {
      this.log(`[aviso] ${ctx.chave}: departamento "${ctx.st.departamento}" sem equipe no Chatwoot`);
      return this.cw.nota(ctx.conta, ctx.conversa, `➡️ Departamento: ${ctx.st.departamento} (equipe ainda não ligada na plataforma)`);
    }
    try {
      await this.cw.atribuirEquipe(ctx.conta, ctx.conversa, Number(equipe));
    } catch (e) {
      this.log(`[erro] ${ctx.chave}: atribuir equipe ${equipe}: ${e.message}`);
      await this.cw.nota(ctx.conta, ctx.conversa, `➡️ Departamento: ${ctx.st.departamento} (não consegui atribuir a equipe)`).catch(() => {});
    }
  }

  // rodízio entre as saídas ligadas (contador por bloco, guardado no armazém)
  blocoDistribuidor(ctx, no) {
    const saidas = ctx.fluxo.saidasDe(no.id).filter((s) => s.tipo === 'distribuir');
    const ordem = (no.acoes.find((a) => a.tipo === 'distribute_contacts')?.cfg?.outputs ?? []).map((o) => String(o.id));
    const ligadas = ordem.map((id) => saidas.find((s) => String(s.cfg.output_id) === id)).filter(Boolean);
    if (!ligadas.length) return this.saida(ctx, no, 'sempre');
    const cont = (this.db.dados.distribuidor ??= {});
    const k = `${ctx.conta}:${ctx.fluxo.id ?? ctx.fluxo.nome}:${no.id}`;
    const n = cont[k] ?? 0;
    cont[k] = n + 1;
    return ligadas[n % ligadas.length].para;
  }

  // ---------- E2: Notificação (aviso no WhatsApp de alguém da equipe) ----------

  // Pela API oficial, texto livre só chega se a pessoa falou com o número nas últimas 24h.
  // Com "notificacao": {"template": "<nome>", "idioma": "pt_BR"} no contas.json, sai por template (chega sempre):
  // o template recebe {{1}} = nome da notificação e {{2}} = mensagem.
  async blocoNotificacao(ctx, no) {
    const tpl = this.contas[ctx.conta]?.notificacao;
    const linhas = [];
    for (const { tipo, cfg } of no.acoes) {
      if (tipo !== 'send_notification') continue;
      const telefone = telefoneCompleto(cfg.phone, cfg.country_code);
      const texto = this.formatar(ctx, cfg.message ?? '');
      if (!telefone || !texto.trim()) continue;
      const template = tpl?.template ? {
        nome: tpl.template, idioma: tpl.idioma ?? 'pt_BR',
        corpo: [{ texto: paramMeta(cfg.name || 'Aviso') }, { texto: paramMeta(texto) }], botoes: [],
      } : undefined;
      try {
        await this.canal.notificar(this.alvo(ctx), { telefone, texto, template });
        linhas.push(`✅ ${telefone}`);
      } catch (e) {
        this.log(`[erro] ${ctx.chave}: notificação para ${telefone}: ${e.message}`);
        linhas.push(`❌ ${telefone} (${e.message})`);
      }
    }
    if (linhas.length) {
      const nome = no.acoes.find((a) => a.cfg?.name)?.cfg.name;
      await this.cw.nota(ctx.conta, ctx.conversa, `🔔 Notificação${nome ? ` "${nome}"` : ''}:\n${linhas.join('\n')}`).catch(() => {});
    }
  }

  // ---------- relógio ----------

  async tick() {
    const tarefas = this.db.vencidas(relogio.agora()).filter((t) => t.tipo.startsWith('g_'));
    // cada conversa na sua fila, sem uma travar as outras
    await Promise.all(tarefas.map((t) => {
      const [conta, conversa] = t.chave.split(':');
      if (!this.fluxoDa(conta)) return null;
      const ctx = { conta, conversa, chave: t.chave };
      return this.serial(t.chave, async () => {
        ctx.st = this.db.conversa(t.chave);
        ctx.fluxo = this.fluxoConversa(conta, ctx.st);
        try { await this.executarTarefa(ctx, t); } catch (e) { this.log(`[erro] tarefa ${t.tipo} ${t.chave}: ${e.message}`); }
        await this.sincronizar(ctx);
        this.db.salvar();
      });
    }));
  }

  async executarTarefa(ctx, t) {
    const { st, fluxo } = ctx;
    if (st.modo !== 'bot' || st.espera?.token !== t.token) return; // já respondeu / mudou de bloco
    const no = fluxo.nos.get(t.no);
    if (!no) return;
    if (t.tipo === 'g_buffer') return this.concluirResposta(ctx, no, st.espera.buffer);
    if (t.tipo === 'g_intervalo') {
      st.espera = null;
      const prox = this.saida(ctx, no, 'sempre');
      return prox ? this.executar(ctx, prox) : this.terminar(ctx);
    }
    if (t.tipo === 'g_tempo') {
      st.espera = null;
      const tipo = { interactive_menu: 'tempoMenu', template: 'tplTempo' }[no.tipo] ?? 'tempo';
      const prox = this.saida(ctx, no, tipo);
      return prox ? this.executar(ctx, prox) : this.terminar(ctx);
    }
  }
}

// parâmetro de template da Meta: sem quebra de linha, tab nem 4+ espaços seguidos, e nunca vazio
export function paramMeta(s) {
  const t = (s ?? '').toString().replace(/\s*\n+\s*/g, ' · ').replace(/\t/g, ' ').replace(/ {4,}/g, '   ').trim();
  return t || '-';
}

// "35999991234" + país 55 -> "5535999991234"; número que já vem com país (12+ dígitos ou "+") fica igual
export function telefoneCompleto(fone, pais = '55') {
  const bruto = (fone ?? '').toString().trim();
  const d = bruto.replace(/\D/g, '');
  if (!d) return '';
  if (bruto.startsWith('+') || d.length > 11) return d;
  return `${(pais ?? '55').toString().replace(/\D/g, '') || '55'}${d}`;
}

// data/hora local da conta -> timestamp
export function localParaTs(data, hhmm, fuso) {
  const [y, m, d] = data.split('-').map(Number);
  const [h, mi] = (hhmm || '00:00').split(':').map(Number);
  const alvo = Date.UTC(y, m - 1, d, h || 0, mi || 0);
  let ts = alvo;
  for (let i = 0; i < 2; i++) {
    const l = agoraNoFuso(ts, fuso);
    const [ly, lm, ld] = l.data.split('-').map(Number);
    ts += alvo - Date.UTC(ly, lm - 1, ld, l.hora, l.minuto);
  }
  return ts;
}

// "2026-11-20T15:00", "2026-11-20 15:00", "20/11/2026 15:00" (hora da conta) ou ISO com fuso
export function lerDataLocal(v, fuso) {
  const s = (v ?? '').toString().trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return Date.parse(s);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2}))?/);
  if (m) return localParaTs(`${m[1]}-${m[2]}-${m[3]}`, `${m[4] ?? '00'}:${m[5] ?? '00'}`, fuso);
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (m) return localParaTs(`${m[3]}-${m[2]}-${m[1]}`, `${m[4] ?? '00'}:${m[5] ?? '00'}`, fuso);
  return NaN;
}

// Intervalo semanal: agora (se estiver dentro de uma janela ligada) ou o começo da próxima janela; null = nenhum dia ligado
export function proximaJanela(semana, agora, fuso) {
  for (let d = 0; d < 8; d++) {
    const l = agoraNoFuso(agora + d * 86_400_000, fuso);
    const j = semana[DIAS[l.dia]];
    if (!j?.enabled) continue;
    const ini = localParaTs(l.data, j.start_time || '00:00', fuso);
    const fim = localParaTs(l.data, j.end_time || '23:59', fuso);
    if (agora < ini) return ini;
    if (agora < fim) return agora;
  }
  return null;
}

function fmtNum(n) {
  if (Number.isNaN(n)) return '';
  return String(Math.round(n * 100) / 100);
}

// separa as tarefas do motor antigo das do motor de grafo (g_*)
export const ehTarefaGrafo = (t) => t.tipo?.startsWith('g_');
