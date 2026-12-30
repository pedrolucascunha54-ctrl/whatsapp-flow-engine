// Estado das conversas + tarefas agendadas, num arquivo JSON (troca atômica: grava .tmp e renomeia)
import fs from 'node:fs';
import path from 'node:path';

export class Armazem {
  constructor(arquivo) {
    this.arquivo = arquivo;
    this.dados = { conversas: {}, tarefas: [] };
    if (arquivo && fs.existsSync(arquivo)) this.dados = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    this.timer = null;
  }

  conversa(chave) {
    return (this.dados.conversas[chave] ??= { modo: null, no: null, vars: {}, vistos: [] });
  }

  agendar(chave, tipo, quando, extra = {}) {
    this.dados.tarefas.push({ chave, tipo, quando, ...extra });
    this.salvar();
  }

  cancelar(chave, tipos) {
    this.dados.tarefas = this.dados.tarefas.filter((t) => !(t.chave === chave && tipos.includes(t.tipo)));
    this.salvar();
  }

  tarefas(chave) {
    return this.dados.tarefas.filter((t) => t.chave === chave);
  }

  // tira da fila e devolve as tarefas vencidas
  vencidas(agora) {
    const prontas = this.dados.tarefas.filter((t) => t.quando <= agora);
    if (prontas.length) {
      this.dados.tarefas = this.dados.tarefas.filter((t) => t.quando > agora);
      this.salvar();
    }
    return prontas.sort((a, b) => a.quando - b.quando);
  }

  salvar() {
    if (!this.arquivo || this.timer) return;
    this.timer = setTimeout(() => this.gravarAgora(), 200);
  }

  gravarAgora() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.arquivo) return;
    fs.mkdirSync(path.dirname(this.arquivo), { recursive: true });
    const tmp = `${this.arquivo}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.dados));
    fs.renameSync(tmp, this.arquivo);
  }
}
