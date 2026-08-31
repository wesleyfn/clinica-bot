const { garantirBanco, carregarBanco, salvarBanco } = require("./store");

const { run } = require("./bot");

const TIMEZONE = "America/Bahia";

const HORA_RELATORIO = 8;
const MINUTO_RELATORIO = 0;

let executando = false;

// ============================================================
// DATA/HORA NO TIMEZONE DA CLÍNICA
// ============================================================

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

// ============================================================
// DIA ÚTIL
// ============================================================

function ehDiaUtil(agora) {
  /*
   * Criamos a data em UTC porque a string YYYY-MM-DD
   * já representa uma data no timezone da clínica.
   *
   * Assim não dependemos do timezone do computador/servidor.
   */

  const data = new Date(`${agora.date}T12:00:00Z`);

  const dia = data.getUTCDay();

  /*
   * 0 = domingo
   * 1 = segunda
   * 2 = terça
   * 3 = quarta
   * 4 = quinta
   * 5 = sexta
   * 6 = sábado
   */

  return dia >= 1 && dia <= 5;
}

// ============================================================
// CONTROLE DE EXECUÇÃO
// ============================================================

function relatorioJaExecutadoHoje() {
  const db = carregarBanco();

  const agora = obterAgora();

  return db.state.lastAutomaticReportDate === agora.date;
}

function marcarRelatorioExecutadoHoje() {
  const db = carregarBanco();

  const agora = obterAgora();

  db.state.lastAutomaticReportDate = agora.date;

  db.state.lastAutomaticReportAt = new Date().toISOString();

  salvarBanco(db);
}

// ============================================================
// VERIFICA SE JÁ PASSOU DO HORÁRIO
// ============================================================

function chegouHorarioRelatorio(agora) {
  const minutosAgora = agora.hour * 60 + agora.minute;

  const minutosRelatorio = HORA_RELATORIO * 60 + MINUTO_RELATORIO;

  /*
   * IMPORTANTE:
   *
   * Antes estávamos fazendo:
   *
   * agora.hour === HORA
   * agora.minute === MINUTO
   *
   * Isso podia perder o horário.
   *
   * Agora, se já passou do horário e ainda não executou
   * hoje, ele executa.
   */

  return minutosAgora >= minutosRelatorio;
}

// ============================================================
// EXECUÇÃO
// ============================================================

async function executarRelatorioAutomatico() {
  if (executando) {
    console.log("⚠️ Já existe uma execução em andamento.");

    return;
  }

  const agora = obterAgora();

  console.log(
    `🕐 Verificação: ${agora.date} ${String(agora.hour).padStart(
      2,
      "0",
    )}:${String(agora.minute).padStart(2, "0")}:${String(agora.second).padStart(
      2,
      "0",
    )}`,
  );

  // ----------------------------------------------------------
  // DIA ÚTIL
  // ----------------------------------------------------------

  if (!ehDiaUtil(agora)) {
    return;
  }

  // ----------------------------------------------------------
  // HORÁRIO
  // ----------------------------------------------------------

  if (!chegouHorarioRelatorio(agora)) {
    return;
  }

  // ----------------------------------------------------------
  // JÁ EXECUTADO?
  // ----------------------------------------------------------

  if (relatorioJaExecutadoHoje()) {
    console.log(`ℹ️ Relatório de ${agora.date} já foi executado.`);

    return;
  }

  // ----------------------------------------------------------
  // EXECUTANDO
  // ----------------------------------------------------------

  executando = true;

  try {
    console.log("\n========================================");

    console.log("⏰ EXECUÇÃO AUTOMÁTICA DO RELATÓRIO");

    console.log(`📅 ${agora.date}`);

    console.log(
      `🕐 Horário atual: ${String(agora.hour).padStart(
        2,
        "0",
      )}:${String(agora.minute).padStart(2, "0")}`,
    );

    console.log(
      `🎯 Horário configurado: ${String(HORA_RELATORIO).padStart(
        2,
        "0",
      )}:${String(MINUTO_RELATORIO).padStart(2, "0")}`,
    );

    console.log("========================================\n");

    /*
     * run() faz:
     *
     * 1. sincronização do Google Calendar
     * 2. processamento dos eventos
     * 3. interpretação pela IA
     * 4. reconciliação dos pacientes
     * 5. cálculo dos recalls
     * 6. envio do WhatsApp
     * 7. registro dos recalls
     */

    await run();

    /*
     * SOMENTE depois que o run() terminou com sucesso
     * marcamos o relatório como executado.
     */

    marcarRelatorioExecutadoHoje();

    console.log("\n✅ Execução automática concluída.");

    console.log(`📌 Dia marcado como processado: ${agora.date}`);
  } catch (erro) {
    console.error("\n❌ Falha na execução automática:", erro);

    /*
     * NÃO marcamos lastAutomaticReportDate.
     *
     * Portanto, se o processo continuar rodando,
     * ele tentará novamente no próximo minuto.
     */
  } finally {
    executando = false;
  }
}

// ============================================================
// INICIAR SCHEDULER
// ============================================================

async function iniciarScheduler() {
  console.log("🤖 Clínica Recall Bot iniciado.");

  console.log(`🌎 Timezone: ${TIMEZONE}`);

  console.log(
    `⏰ Relatório: segunda a sexta às ${String(HORA_RELATORIO).padStart(
      2,
      "0",
    )}:${String(MINUTO_RELATORIO).padStart(2, "0")}`,
  );

  garantirBanco();

  console.log("🔄 Scheduler verificando a cada 60 segundos.");

  /*
   * Verifica imediatamente.
   */
  await executarRelatorioAutomatico();

  /*
   * Depois verifica a cada minuto.
   */
  setInterval(async () => {
    try {
      await executarRelatorioAutomatico();
    } catch (erro) {
      console.error("❌ Erro no scheduler:", erro);
    }
  }, 60 * 1000);
}

// ============================================================
// START
// ============================================================

iniciarScheduler().catch((erro) => {
  console.error("❌ Scheduler morreu:", erro);

  process.exit(1);
});
