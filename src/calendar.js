const fs = require("fs");
const { google } = require("googleapis");
const { config } = require("./config");

// Cache global em memória para as cores da agenda (evita requisições repetidas na listagem)
let cacheConfigAgenda = null;
let cacheTabelaCores = null;

function obterCalendar() {
  if (!fs.existsSync(config.paths.googleCredentials)) {
    throw new Error(
      `Credencial do Google não encontrada:\n${config.paths.googleCredentials}`,
    );
  }

  const auth = new google.auth.GoogleAuth({
    keyFile: config.paths.googleCredentials,
    scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
  });

  return google.calendar({
    version: "v3",
    auth,
  });
}

/**
 * Carrega as tabelas de cores e configurações necessárias para traduzir as cores
 */
async function carregarMetadadosDeCores(calendar) {
  if (!cacheConfigAgenda || !cacheTabelaCores) {
    const [calendarRes, colorsRes] = await Promise.all([
      calendar.calendars.get({ calendarId: config.calendarId }),
      calendar.colors.get(),
    ]);
    cacheConfigAgenda = calendarRes.data;
    cacheTabelaCores = colorsRes.data;
  }
}

/**
 * Traduz o estado de cores do evento para uma cor Hexadecimal baseada na sua tabela real
 */
function extrairHexColor(evento) {
  // 1. Se a conta já migrou para o novo sistema de Labels (Rótulos)
  if (evento.eventLabelId && cacheConfigAgenda) {
    const labels = cacheConfigAgenda.labelProperties?.eventLabels || [];
    const labelEncontrado = labels.find((l) => l.id === evento.eventLabelId);
    if (labelEncontrado) return labelEncontrado.backgroundColor?.toLowerCase();
  }

  // 2. Se o evento usar o colorId legado clássico
  if (evento.colorId && cacheTabelaCores?.event) {
    const corEvento = cacheTabelaCores.event[evento.colorId];
    if (corEvento) return corEvento.background?.toLowerCase();
  }

  // 3. Fallback: Cor padrão da agenda inteira
  if (cacheConfigAgenda && cacheTabelaCores?.calendar) {
    const corAgendaId = cacheConfigAgenda.colorId || "1";
    const corAgenda = cacheTabelaCores.calendar[corAgendaId];
    if (corAgenda) return corAgenda.background?.toLowerCase();
  }

  return "#ac725e"; // Fallback de contingência caso os metadados falhem
}

/**
 * Processa as suas regras de negócio da clínica baseadas na cor hexadecimal
 */
function mapearRegrasPorCor(hexColor) {
  let resultado = {
    isPatient: true,
    status: "confirmed",
  };

  switch (hexColor) {
    case "#d50000": // Cor 11 - Tomate
      resultado.isPatient = true;
      resultado.status = "cancelled"; // ou "absent" conforme preferir
      break;

    case "#f6bf26": // Cor 5 - Banana
      resultado.isPatient = true;
      resultado.status = "unconfirmed";
      break;

    case "#0b8043": // Cor 10 - Manjericão
    case "#33b679": // Cor 14 - Sálvia (Evento)
    case "#b3dc6c": // Cor 14 - Sálvia (Agenda)
    case "#e67c73": // Cor 4 - Flamingo
    case "#8e24aa": // Cor 3 - Uva
    case "#616161": // Cor 8 - Grafite
      resultado.isPatient = false;
      resultado.status = "confirmed";
      break;

    case "#7986cb": // Cor 1 - Lavanda
      resultado.isPatient = true;
      resultado.status = "attended";
      break;

    default:
      // Deixa marcado para sua função posterior analisar se é da Monique
      resultado.isPatient = null;
      resultado.status = "confirmed";
      break;
  }

  return resultado;
}

function simplificarEvento(evento) {
  const inicio = evento.start?.dateTime || evento.start?.date || null;

  // Resolve a cor hexadecimal e aplica as regras mapeadas
  const hexColor = extrairHexColor(evento);
  const regras = mapearRegrasPorCor(hexColor);

  return {
    id: evento.id,
    summary: evento.summary || "",
    description: evento.description || "",
    date: inicio ? inicio.substring(0, 10) : null,
    start: inicio,
    colorHex: hexColor,
    isPatient: regras.isPatient !== null ? regras.isPatient : undefined,
    status:
      regras.isPatient !== null ? regras.status : evento.status || "confirmed",
    colorId: evento.colorId || null,
    isDeleted:
      evento.status === "cancelled" && !evento.summary && !evento.start,
  };
}

async function buscarTodos(calendar, parametros) {
  const eventos = [];
  let pageToken = undefined;

  // Garante o carregamento dos metadados de cores antes de processar os itens
  await carregarMetadadosDeCores(calendar);

  do {
    const response = await calendar.events.list({
      ...parametros,
      pageToken,
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 2500,
    });

    eventos.push(...(response.data.items || []));
    pageToken = response.data.nextPageToken;
  } while (pageToken);

  return eventos.map(simplificarEvento);
}

async function sincronizacaoInicial() {
  const calendar = obterCalendar();

  const agora = new Date();

  const inicio = new Date(agora);

  inicio.setFullYear(inicio.getFullYear() - config.lookbackYears);

  inicio.setHours(0, 0, 0, 0);

  console.log(`📅 Buscando últimos ${config.lookbackYears} ano(s)...`);

  const eventos = [];

  let pageToken = undefined;
  let syncToken = null;

  do {
    const response = await calendar.events.list({
      calendarId: config.calendarId,

      timeMin: inicio.toISOString(),

      timeMax: agora.toISOString(),

      singleEvents: true,

      maxResults: 2500,

      pageToken,
    });

    eventos.push(...(response.data.items || []));

    pageToken = response.data.nextPageToken;

    if (response.data.nextSyncToken) {
      syncToken = response.data.nextSyncToken;
    }
  } while (pageToken);

  return {
    events: eventos.map(simplificarEvento),

    syncToken,
  };
}

async function sincronizacaoIncremental(syncToken) {
  const calendar = obterCalendar();
  const eventos = [];
  let pageToken;
  let novoSyncToken = syncToken;

  await carregarMetadadosDeCores(calendar);

  do {
    const response = await calendar.events.list({
      calendarId: config.calendarId,
      syncToken,
      pageToken,
      singleEvents: true,
      maxResults: 2500,
    });

    eventos.push(...(response.data.items || []));
    pageToken = response.data.nextPageToken;

    if (response.data.nextSyncToken) {
      novoSyncToken = response.data.nextSyncToken;
    }
  } while (pageToken);

  return {
    events: eventos.map(simplificarEvento),
    syncToken: novoSyncToken,
  };
}

async function diagnosticarEvento(eventoId) {
  const calendar = obterCalendar();

  const response = await calendar.events.get({
    calendarId: config.calendarId,
    eventId: eventoId,
    eventLabelVersion: 1, // Mantido para análise manual profunda via terminal
  });

  console.log("\n========== EVENTS.GET ==========");
  console.log(JSON.stringify(response.data, null, 2));
  console.log("================================\n");

  return response.data;
}

async function diagnosticarCores() {
  const calendar = obterCalendar();

  const response = await calendar.colors.get();

  console.log("\n========== CORES ==========");
  console.log(JSON.stringify(response.data, null, 2));
  console.log("===========================\n");

  return response.data;
}

module.exports = {
  sincronizacaoInicial,
  sincronizacaoIncremental,
  diagnosticarEvento,
  diagnosticarCores,
};
