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

  // Cor 11 = Tomate (Falta) ou status cancelado/absent na interpretação
  if (
    evento.colorId === "11" ||
    interpretacao.status === "cancelled" ||
    interpretacao.status === "absent"
  ) {
    return true;
  }

  const texto = `${evento.summary} ${evento.description}`.toLowerCase();

  return /\b(cancelado|cancelada|cancelamento|desmarcado|desmarcada|falta|faltou)\b/.test(
    texto,
  );
}

function contaComoVisita(evento, interpretacao) {
  if (eventoCancelado(evento, interpretacao)) {
    return false;
  }

  // Cor 5 = Banana (Não confirmado) -> NÃO CONSIDERAR PRESENÇA
  if (evento.colorId === "5" || interpretacao.status === "unconfirmed") {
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

function salvarEvento(db, evento, listaInterpretacoes) {
  const registro = {
    id: evento.id,
    summary: evento.summary,
    description: evento.description,
    date: evento.date,
    status: evento.status,
    colorId: evento.colorId,
    interpretations: listaInterpretacoes,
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
    (visita) =>
      visita.googleEventId === evento.id && visita.patientId === paciente.id,
  );

  if (existente) {
    existente.cancelled = evento.status === "cancelled";
    existente.colorId = evento.colorId;
    return false;
  }

  db.visits.push({
    id: novoId("visit", db.visits),
    patientId: paciente.id,
    date: evento.date,
    googleEventId: evento.id,
    originalTitle: evento.summary,
    colorId: evento.colorId,
    cancelled: false,
    createdAt: new Date().toISOString(),
  });

  return true;
}

async function processarEventos(db, eventos) {
  if (eventos.length === 0) {
    return { events: 0, patients: 0, visits: 0, reviews: 0 };
  }

  // Filtra prévia de lembretes cor "3" (Uva)
  const eventosFiltrados = eventos.filter((e) => e.colorId !== "3");

  console.log(
    `🤖 Interpretando ${eventosFiltrados.length} evento(s) válidos...`,
  );

  const interpretacoes = await interpretarEventos(eventosFiltrados);

  const mapa = new Map();
  for (const item of interpretacoes) {
    if (!mapa.has(item.id)) {
      mapa.set(item.id, []);
    }
    mapa.get(item.id).push(item);
  }

  let pacientesNovos = 0;
  let visitasNovas = 0;
  let revisoes = 0;

  for (const evento of eventosFiltrados) {
    const listaInterpretacoes = mapa.get(evento.id) || [];

    salvarEvento(db, evento, listaInterpretacoes);

    for (const interpretacao of listaInterpretacoes) {
      if (!interpretacao.isPatient || !interpretacao.name) {
        continue;
      }

      if (!contaComoVisita(evento, interpretacao)) {
        continue;
      }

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
       * Evento removido do Google Calendar.
       *
       * Precisamos remover:
       *
       * 1. evento armazenado
       * 2. visitas relacionadas
       *
       * Caso contrário, uma visita apagada continuaria
       * contando para o recall.
       */
      if (evento.isDeleted) {
        console.log(`🗑️ Evento removido: ${evento.id}`);

        db.events = db.events.filter((e) => e.id !== evento.id);

        db.visits = db.visits.filter(
          (visita) => visita.googleEventId !== evento.id,
        );

        continue;
      }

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
    if (erro.code !== 410) throw erro;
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
  console.log(
    `\nClínica Recall Bot\n\nComandos:\n  npm run setup\n  npm run sync\n  npm run report\n  npm run run\n`,
  );
}

async function main() {
  const comando = process.argv[2];
  if (!comando) return ajuda();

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

if (require.main === module) {
  main().catch((erro) => {
    console.error("\n❌ ERRO:", erro.message);

    if (process.env.DEBUG === "true") {
      console.error(erro);
    }

    process.exit(1);
  });
}

module.exports = {
  run,
  sync,
  setup,
};
