const { config, validate } = require("./config");

const {
  garantirBanco,
  carregarBanco,
  salvarBanco,
  novoId,
} = require("./store");

const {
  sincronizacaoInicial,
  sincronizacaoIncremental,
} = require("./calendar");

const { interpretarEventos } = require("./ai");

const { resolverPaciente } = require("./patients");

const { enviarRelatorio } = require("./report");

function eventoCancelado(evento, interpretacao) {
  if (evento.status === "cancelled") {
    return true;
  }

  const texto = `${evento.summary} ${evento.description}`.toLowerCase();

  return (
    /\b(cancelado|cancelada|cancelamento|desmarcado|desmarcada)\b/.test(
      texto,
    ) || interpretacao.status === "cancelled"
  );
}

function contaComoVisita(evento, interpretacao) {
  if (eventoCancelado(evento, interpretacao)) {
    return false;
  }

  if (interpretacao.status === "attended") {
    return true;
  }

  if (interpretacao.status === "scheduled") {
    return config.countScheduledAsVisit;
  }

  if (interpretacao.status === "unknown") {
    return config.countUnknownAsVisit;
  }

  return false;
}

function salvarEvento(db, evento, interpretacao) {
  const registro = {
    id: evento.id,

    summary: evento.summary,

    description: evento.description,

    date: evento.date,

    status: evento.status,

    interpretation: interpretacao,

    updatedAt: new Date().toISOString(),
  };

  const indice = db.events.findIndex((e) => e.id === evento.id);

  if (indice >= 0) {
    db.events[indice] = registro;
  } else {
    db.events.push(registro);
  }
}

function salvarVisita(db, paciente, evento) {
  const existente = db.visits.find(
    (visita) => visita.googleEventId === evento.id,
  );

  if (existente) {
    existente.cancelled = evento.status === "cancelled";

    return false;
  }

  db.visits.push({
    id: novoId("visit", db.visits),

    patientId: paciente.id,

    date: evento.date,

    googleEventId: evento.id,

    originalTitle: evento.summary,

    cancelled: false,

    createdAt: new Date().toISOString(),
  });

  return true;
}

async function processarEventos(db, eventos) {
  if (eventos.length === 0) {
    return {
      events: 0,
      patients: 0,
      visits: 0,
      reviews: 0,
    };
  }

  console.log(`🤖 Interpretando ${eventos.length} evento(s)...`);

  const interpretacoes = await interpretarEventos(eventos);

  const mapa = new Map(interpretacoes.map((item) => [item.id, item]));

  let pacientesNovos = 0;
  let visitasNovas = 0;
  let revisoes = 0;

  for (const evento of eventos) {
    const interpretacao = mapa.get(evento.id);

    if (!interpretacao) {
      continue;
    }

    salvarEvento(db, evento, interpretacao);

    /*
     * Não é paciente.
     */

    if (!interpretacao.isPatient || !interpretacao.name) {
      continue;
    }

    /*
     * Não conta como visita.
     */

    if (!contaComoVisita(evento, interpretacao)) {
      continue;
    }

    /*
     * IA não tem confiança suficiente.
     */

    if (Number(interpretacao.confidence || 0) < config.reviewThreshold) {
      db.reviews.push({
        id: novoId("review", db.reviews),

        eventId: evento.id,

        reason: "low_interpretation_confidence",

        eventTitle: evento.summary,

        interpretation: interpretacao,

        createdAt: new Date().toISOString(),
      });

      revisoes++;

      continue;
    }

    const resultado = await resolverPaciente(db, interpretacao, evento);

    /*
     * Caso ambíguo.
     */

    if (resultado.review) {
      db.reviews.push(resultado.review);

      revisoes++;

      continue;
    }

    if (resultado.method === "new") {
      pacientesNovos++;
    }

    if (salvarVisita(db, resultado.patient, evento)) {
      visitasNovas++;
    }
  }

  return {
    events: eventos.length,

    patients: pacientesNovos,

    visits: visitasNovas,

    reviews: revisoes,
  };
}

async function setup() {
  validate();

  garantirBanco();

  const db = carregarBanco();

  if (db.state.setupCompleted) {
    throw new Error(
      "O banco já foi inicializado. Não execute setup novamente.",
    );
  }

  console.log(`📅 Buscando últimos ${config.lookbackYears} ano(s)...`);

  const resultado = await sincronizacaoInicial();

  const estatisticas = await processarEventos(db, resultado.events);

  db.state.setupCompleted = true;

  db.state.syncToken = resultado.syncToken;

  db.state.lastSyncAt = new Date().toISOString();

  salvarBanco(db);

  console.log("\n==============================");

  console.log("✅ BANCO INICIALIZADO");

  console.log("==============================");

  console.log(`Eventos:   ${estatisticas.events}`);

  console.log(`Pacientes: ${estatisticas.patients}`);

  console.log(`Visitas:   ${estatisticas.visits}`);

  console.log(`Revisões:  ${estatisticas.reviews}`);

  console.log("\n📱 Nenhuma mensagem foi enviada.");
}

async function sync() {
  validate();

  const db = carregarBanco();

  if (!db.state.setupCompleted) {
    throw new Error("Execute primeiro: npm run setup");
  }

  let resultado;

  try {
    resultado = await sincronizacaoIncremental(db.state.syncToken);
  } catch (erro) {
    /*
     * Google pode invalidar o syncToken.
     */

    if (erro.code !== 410) {
      throw erro;
    }

    console.log("♻️ Sync token expirou. Fazendo sincronização novamente...");

    resultado = await sincronizacaoInicial();
  }

  const estatisticas = await processarEventos(db, resultado.events);

  db.state.syncToken = resultado.syncToken || db.state.syncToken;

  db.state.lastSyncAt = new Date().toISOString();

  salvarBanco(db);

  console.log(`🔄 Eventos processados: ${estatisticas.events}`);

  console.log(`👤 Pacientes novos: ${estatisticas.patients}`);

  console.log(`📅 Visitas novas: ${estatisticas.visits}`);

  console.log(`🔎 Revisões: ${estatisticas.reviews}`);
}

async function run() {
  await sync();

  await enviarRelatorio();
}

function ajuda() {
  console.log(`

Clínica Recall Bot

Comandos:

  npm run setup

      Cria o banco inicial usando o histórico
      do Google Calendar.

      NÃO envia WhatsApp.

  npm run sync

      Sincroniza novos eventos.

  npm run report

      Procura pacientes que precisam
      ser lembrados e envia o relatório.

  npm run run

      Faz sync + relatório.

`);
}

async function main() {
  const comando = process.argv[2];

  if (!comando) {
    ajuda();

    return;
  }

  switch (comando) {
    case "setup":
      await setup();
      break;

    case "sync":
      await sync();
      break;

    case "report":
      await enviarRelatorio();
      break;

    case "run":
      await run();
      break;

    default:
      ajuda();
  }
}

main().catch((erro) => {
  console.error("\n❌ ERRO:", erro.message);

  if (process.env.DEBUG === "true") {
    console.error(erro);
  }

  process.exit(1);
});
