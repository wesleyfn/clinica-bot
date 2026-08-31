const { garantirBanco, carregarBanco, salvarBanco } = require("./store");
const { run } = require("./bot");

const TIMEZONE = "America/Bahia";

const HORA_RELATORIO = 8;
const MINUTO_RELATORIO = 0;

let executando = false;

function obterAgora() {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());

  const valores = {};

  for (const parte of partes) {
    if (parte.type !== "literal") {
      valores[parte.type] = parte.value;
    }
  }

  return {
    year: Number(valores.year),
    month: Number(valores.month),
    day: Number(valores.day),
    hour: Number(valores.hour),
    minute: Number(valores.minute),
    second: Number(valores.second),

    date: `${valores.year}-${valores.month}-${valores.day}`,
  };
}

function ehDiaUtil(agora) {
  /*
   * JS:
   * 0 = domingo
   * 1 = segunda
   * ...
   * 6 = sábado
   *
   * Como estamos trabalhando com timezone local,
   * calculamos o dia usando a data formatada.
   */
  const data = new Date(`${agora.date}T12:00:00`);

  const dia = data.getDay();

  return dia >= 1 && dia <= 5;
}

function relatorioJaExecutadoHoje() {
  const db = carregarBanco();

  return db.state.lastAutomaticReportDate === obterAgora().date;
}

function marcarRelatorioExecutadoHoje() {
  const db = carregarBanco();

  db.state.lastAutomaticReportDate = obterAgora().date;

  db.state.lastAutomaticReportAt = new Date().toISOString();

  salvarBanco(db);
}

async function executarRelatorioAutomatico() {
  if (executando) {
    console.log("⚠️ Já existe uma execução em andamento.");

    return;
  }

  const agora = obterAgora();

  if (!ehDiaUtil(agora)) {
    return;
  }

  if (agora.hour !== HORA_RELATORIO || agora.minute !== MINUTO_RELATORIO) {
    return;
  }

  if (relatorioJaExecutadoHoje()) {
    return;
  }

  executando = true;

  try {
    console.log("\n========================================");

    console.log("⏰ EXECUÇÃO AUTOMÁTICA DO RELATÓRIO");

    console.log(`📅 ${agora.date}`);

    console.log("========================================\n");

    /*
     * run():
     *
     * 1. sincroniza Google Calendar
     * 2. processa novos eventos
     * 3. identifica pacientes
     * 4. calcula recalls
     * 5. envia WhatsApp
     * 6. registra recalls somente após
     *    confirmação do WhatsApp
     */
    await run();

    /*
     * Só marcamos o dia como executado
     * depois que todo o fluxo terminou.
     */
    marcarRelatorioExecutadoHoje();

    console.log("\n✅ Execução automática concluída.");
  } catch (erro) {
    console.error("\n❌ Falha na execução automática:", erro);

    /*
     * NÃO marcamos o dia como executado.
     *
     * Assim o processo pode tentar novamente
     * no próximo ciclo.
     */
  } finally {
    executando = false;
  }
}

async function iniciarScheduler() {
  console.log("🤖 Clínica Recall Bot iniciado.");

  console.log(`🌎 Timezone: ${TIMEZONE}`);

  console.log("⏰ Relatório: segunda a sexta às 08:00");

  garantirBanco();

  /*
   * Verifica imediatamente.
   */
  await executarRelatorioAutomatico();

  /*
   * Depois verifica uma vez por minuto.
   *
   * Isso evita depender de setTimeout de 8 horas
   * e facilita recuperação após reinicialização.
   */
  setInterval(async () => {
    try {
      await executarRelatorioAutomatico();
    } catch (erro) {
      console.error("❌ Erro no scheduler:", erro);
    }
  }, 60 * 1000);
}

iniciarScheduler().catch((erro) => {
  console.error("❌ Scheduler morreu:", erro);

  process.exit(1);
});
