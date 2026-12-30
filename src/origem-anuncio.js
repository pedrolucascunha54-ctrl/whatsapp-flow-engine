// Quem chegou por anúncio (Click to WhatsApp da Meta).
// A ponte Evolution marca o contato quando a mensagem traz a marca do anúncio;
// o motor lê como campo de sistema "veio_de_anuncio" (sim | nao) nas condições do fluxo.
// A marca fica guardada: as mensagens seguintes da mesma pessoa não trazem mais o anúncio.
import fs from 'node:fs';
import path from 'node:path';

// a mensagem veio de um anúncio?
export function ehDeAnuncio(d) {
  const m = d?.message ?? {};
  const ctxs = [d?.contextInfo, m.messageContextInfo, ...Object.values(m).map((x) => x?.contextInfo)].filter(Boolean);
  for (const c of ctxs) {
    const ad = c.externalAdReply;
    if (ad && (ad.sourceType === 'ad' || ad.sourceId || ad.ctwaClid)) return true;
    if (/fb_ads|ctwa|(^|_)ads?$/i.test(String(c.conversionSource ?? ''))) return true;
    if (/ctwa|(^|_)ads?$/i.test(String(c.entryPointConversionSource ?? ''))) return true;
    if (c.ctwaPayload || c.ctwaSignals) return true;
  }
  return false;
}

export function criarOrigemAnuncio({ raiz, arquivo = 'dados/origem-anuncio.json', log = () => {} } = {}) {
  const caminho = raiz ? path.resolve(raiz, arquivo) : null;
  let dados = {};
  if (caminho) try { dados = JSON.parse(fs.readFileSync(caminho, 'utf8')); } catch {}
  const chave = (conta, tel) => `${conta}:${String(tel ?? '').replace(/\D/g, '')}`;
  return {
    marcar(conta, tel) {
      if (conta == null || !tel) return;
      const k = chave(conta, tel);
      if (dados[k]) return;
      dados[k] = new Date().toISOString();
      if (caminho) fs.mkdir(path.dirname(caminho), { recursive: true }, () => fs.writeFile(caminho, JSON.stringify(dados), () => {}));
      log(`[origem] ${k} veio de anúncio`);
    },
    veio(conta, tel) {
      if (conta == null || !tel) return false;
      return Boolean(dados[chave(conta, tel)]);
    },
  };
}
