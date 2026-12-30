// IA do robô (Claude). Usada pelo bloco "IA" da Leona, pelo menu inteligente e pelo carrossel.
// - escolher(): entende a mensagem e devolve UMA chave de saída (ferramenta com enum = nunca inventa chave)
// - gasto por conta e por mês em dados/gasto-ia.json; passou do limite = devolve null (o motor segue pelo plano B)
import fs from 'node:fs';

const API = 'https://api.anthropic.com/v1/messages';

// creditos = { tem(conta), gastar(conta) }: 1 chamada = 1 crédito (sem saldo = null, o motor segue pelo plano B)
export function criarIA({ chave, modelo = 'claude-haiku-5-5', arquivoGasto, limites = {}, precoEntrada = 1, precoSaida = 5, log = console.log, creditos = null, contexto = null }) {
  // contexto(conta) = texto extra pro sistema (ex.: catálogo da loja); se falhar, segue sem
  const extra = async (conta) => { try { return (await contexto?.(conta)) || ''; } catch { return ''; } };
  const ativa = Boolean(chave);
  if (!ativa) log('[ia] desligada (falta ANTHROPIC_API_KEY)');

  let gasto = {};
  try { gasto = JSON.parse(fs.readFileSync(arquivoGasto, 'utf8')); } catch {}
  const mes = () => new Date().toISOString().slice(0, 7);
  const doMes = (conta) => ((gasto[conta] ??= {})[mes()] ??= { chamadas: 0, entrada: 0, saida: 0, usd: 0 });
  const limite = (conta) => Number(limites[conta] ?? limites.padrao ?? 10); // US$ por mês
  // conta com chave própria: usa a dela, sem limite e sem créditos
  const propria = (conta) => creditos?.chaveDa?.(conta) ?? null;
  const podeGastar = (conta) => Boolean(propria(conta)) || (doMes(conta).usd < limite(conta) && (!creditos || creditos.tem(conta)));

  function anotar(conta, uso) {
    const g = doMes(conta);
    g.chamadas += 1;
    g.entrada += uso?.input_tokens ?? 0;
    g.saida += uso?.output_tokens ?? 0;
    g.usd = Number(((g.entrada * precoEntrada + g.saida * precoSaida) / 1e6).toFixed(4));
    if (arquivoGasto) fs.writeFile(arquivoGasto, JSON.stringify(gasto), () => {});
  }

  async function chamar(conta, corpo) {
    const dela = propria(conta);
    const r = await fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': dela ?? chave, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: modelo, ...corpo }),
      signal: AbortSignal.timeout(30_000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      // chave da conta recusada ou sem saldo: marca e a próxima chamada já usa a nossa (com créditos)
      if (dela && (r.status === 401 || r.status === 403 || /credit|billing|balance/i.test(j.error?.message ?? ''))) creditos.chaveFalhou(conta, r.status === 401 ? 'chave inválida' : 'sem saldo na Anthropic');
      throw new Error(`Claude ${r.status}: ${j.error?.message ?? 'erro'}`);
    }
    if (dela) return j; // chave própria: não conta no nosso gasto nem gasta crédito
    anotar(conta, j.usage);
    creditos?.gastar(conta);
    return j;
  }

  // conteúdo do usuário: texto + imagem (quando a mensagem é um link de imagem e o bloco pede pra entender imagem)
  function conteudo(mensagem, { imagem } = {}) {
    const partes = [];
    const txt = (mensagem ?? '').trim();
    // cada linha que é só um link = anexo (foto, ou PDF como documento); o resto segue como texto
    const links = txt.split('\n').map((l) => l.trim()).filter((l) => /^https?:\/\/\S+$/.test(l)).slice(0, 3);
    if (imagem) for (const url of links) partes.push(/\.pdf(\?|$)/i.test(url) ? { type: 'document', source: { type: 'url', url } } : { type: 'image', source: { type: 'url', url } });
    partes.push({ type: 'text', text: txt || '(mensagem vazia)' });
    return partes;
  }

  const historicoTexto = (h = []) => (h.length
    ? `Conversa até agora (mais antigas primeiro):\n${h.map((m) => `${m.quem === 'robo' ? 'Atendente' : 'Cliente'}: ${m.texto}`).join('\n')}`
    : '');

  /**
   * Escolhe uma saída. opcoes = [{ chave, descricao }]. Devolve { chave, resposta } ou null (desligada, sem saldo ou erro).
   * comResposta = também escreve a resposta pro cliente (bloco com "responder automaticamente").
   */
  async function escolher(conta, { sistema = '', mensagem, opcoes, reserva, historico, comResposta = false, imagem = false }) {
    if ((!ativa && !propria(conta)) || !opcoes?.length) return null;
    if (!podeGastar(conta)) { log(`[ia] conta ${conta} passou do limite do mês (US$ ${limite(conta)})`); return null; }
    const chaves = [...new Set(opcoes.map((o) => o.chave))];
    const lista = opcoes.map((o) => `- ${o.chave}: ${o.descricao || o.chave}`).join('\n');
    const regras = [
      'Você está num atendimento de WhatsApp. Escolha a saída que melhor combina com a ÚLTIMA mensagem do cliente.',
      `Saídas possíveis:\n${lista}`,
      reserva ? `Se nenhuma combinar, ou a mensagem não disser nada útil, escolha "${reserva}".` : '',
      comResposta ? 'Escreva também a resposta curta e simpática que o atendente mandaria, em português do Brasil, no tom do negócio.' : 'Não escreva resposta pro cliente.',
    ].filter(Boolean).join('\n');
    const propriedades = { saida: { type: 'string', enum: reserva && !chaves.includes(reserva) ? [...chaves, reserva] : chaves } };
    if (comResposta) propriedades.resposta = { type: 'string', description: 'mensagem pro cliente' };
    try {
      const j = await chamar(conta, {
        max_tokens: comResposta ? 600 : 100,
        system: [sistema, await extra(conta), regras, historicoTexto(historico)].filter(Boolean).join('\n\n'),
        messages: [{ role: 'user', content: conteudo(mensagem, { imagem }) }],
        tools: [{ name: 'escolher_saida', description: 'Registra a saída escolhida', input_schema: { type: 'object', properties: propriedades, required: Object.keys(propriedades) } }],
        tool_choice: { type: 'tool', name: 'escolher_saida' },
      });
      const uso = j.content?.find((c) => c.type === 'tool_use')?.input ?? {};
      return { chave: uso.saida ?? reserva ?? null, resposta: uso.resposta ?? '' };
    } catch (e) {
      log(`[ia] conta ${conta}: ${e.message}`);
      return null;
    }
  }

  /** Só escreve uma resposta (bloco de IA sem saídas por intenção). Devolve texto ou null. */
  async function responder(conta, { sistema = '', mensagem, historico, imagem = false }) {
    if (!ativa && !propria(conta)) return null;
    if (!podeGastar(conta)) { log(`[ia] conta ${conta} passou do limite do mês`); return null; }
    try {
      const j = await chamar(conta, {
        max_tokens: 600,
        system: [sistema, await extra(conta), 'Responda em português do Brasil, curto, como numa conversa de WhatsApp.', historicoTexto(historico)].filter(Boolean).join('\n\n'),
        messages: [{ role: 'user', content: conteudo(mensagem, { imagem }) }],
      });
      return j.content?.filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim() || null;
    } catch (e) {
      log(`[ia] conta ${conta}: ${e.message}`);
      return null;
    }
  }

  return { ativa, escolher, responder, gastoDoMes: (conta) => ({ ...doMes(conta), limite: limite(conta) }) };
}
