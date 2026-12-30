// Bloco Condicional (evaluate_condition) da Leona: ruleType all|any + conditions[] por categoria.
// Função pura: recebe um "ambiente" com o que precisa (sem chamar API), fácil de testar.

const DIAS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const ABREV = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const formatos = new Map();

// data/hora no fuso da conta
export function agoraNoFuso(ts, fuso = 'America/Sao_Paulo') {
  let f = formatos.get(fuso);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
    });
    formatos.set(fuso, f);
  }
  const o = Object.fromEntries(f.formatToParts(new Date(ts)).map((p) => [p.type, p.value]));
  return { data: `${o.year}-${o.month}-${o.day}`, dia: ABREV.indexOf(o.weekday), hora: +o.hour, minuto: +o.minute };
}

const baixa = (s) => (s ?? '').toString().trim().toLowerCase();

// "19,90" -> 19.9 ; "R$ 1.234,50" -> 1234.5 ; vazio/inválido -> NaN
export function numero(v) {
  if (typeof v === 'number') return v;
  let s = (v ?? '').toString().replace(/[^\d,.-]/g, '');
  if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  return Number(s);
}

// operadores de campo (field, custom_field, global_variable)
// texto: sem diferença de maiúscula/minúscula (a Leona diferencia; aqui só ficamos mais tolerantes)
export function comparar(op, valor, esperado, tipo) {
  const a = baixa(valor);
  const b = baixa(esperado);
  switch (op) {
    case 'equal': return a === b;
    case 'different': return a !== b;
    case 'contains': return b !== '' && a.includes(b);
    case 'not_contains': return b === '' || !a.includes(b);
    case 'starts_with': return a.startsWith(b);
    case 'has_value': return a !== '';
    case 'type': return baixa(tipo ?? (a ? 'text' : '')) === b;
    case 'greater_than': return numero(valor) > numero(esperado);
    case 'less_than': return numero(valor) < numero(esperado);
    case 'greater_or_equal': return numero(valor) >= numero(esperado);
    case 'less_or_equal': return numero(valor) <= numero(esperado);
    case 'numeric_equal': return numero(valor) === numero(esperado);
    default: return false;
  }
}

function sistema(c, amb) {
  const op = c.systemOperator ?? 'equal';
  const t = agoraNoFuso(amb.agora, amb.fuso);
  switch (c.systemSubtype) {
    case 'tag': {
      const tem = amb.etiquetas.some((e) => baixa(e) === baixa(c.tagName));
      return op === 'different' ? !tem : tem;
    }
    case 'weekday': {
      const igual = DIAS[t.dia] === baixa(c.weekday);
      return op === 'different' ? !igual : igual;
    }
    case 'time': {
      const agora = t.hora * 60 + t.minuto;
      const alvo = Number(c.time ?? 0) * 60 + Number(c.timeMinute ?? 0);
      if (op === 'before') return agora < alvo;
      if (op === 'after') return agora > alvo;
      if (op === 'during') return t.hora === Number(c.time ?? -1); // durante aquela hora cheia
      return agora === alvo;
    }
    case 'date': {
      const alvo = (c.date ?? '').slice(0, 10);
      if (op === 'before') return t.data < alvo;
      if (op === 'after') return t.data > alvo;
      return t.data === alvo;
    }
    case 'message_window': {
      const aberta = amb.janelaAberta;
      return op === 'closed' ? !aberta : aberta;
    }
    default: return false;
  }
}

export function avaliarUma(c, amb) {
  switch (c.category) {
    case 'system': return sistema(c, amb);
    case 'attendance': return amb.atendimento === c.attendanceStatus;
    case 'attendant': return (c.user_ids ?? []).map(String).includes(String(amb.atendente ?? ''));
    case 'field': {
      const v = amb.sistema(c.fieldName);
      return comparar(c.fieldOperator, v, amb.resolver(c.fieldValue));
    }
    case 'custom_field': {
      const { valor, tipo } = amb.campo(c.fieldName);
      return comparar(c.fieldOperator, valor, amb.resolver(c.fieldValue), tipo);
    }
    case 'global_variable': {
      return comparar(c.fieldOperator, amb.global(c.fieldName), amb.resolver(c.fieldValue));
    }
    default: return false;
  }
}

export function avaliar(cfg, amb) {
  const lista = cfg?.conditions ?? [];
  if (!lista.length) return true; // condicional vazio = sempre verdadeiro
  const tipo = cfg.ruleType ?? cfg.rule_type ?? 'all';
  return tipo === 'any' ? lista.some((c) => avaliarUma(c, amb)) : lista.every((c) => avaliarUma(c, amb));
}
