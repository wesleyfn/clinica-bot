const fs = require("fs");

const { google } = require("googleapis");

const { config } = require("./config");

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

function simplificarEvento(evento) {
  const inicio = evento.start?.dateTime || evento.start?.date || null;

  return {
    id: evento.id,

    summary: evento.summary || "",

    description: evento.description || "",

    date: inicio ? inicio.substring(0, 10) : null,

    start: inicio,

    status: evento.status || "confirmed",
  };
}

async function buscarTodos(calendar, parametros) {
  const eventos = [];

  let pageToken = undefined;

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

  const eventos = await buscarTodos(calendar, {
    calendarId: config.calendarId,

    timeMin: inicio.toISOString(),

    timeMax: agora.toISOString(),
  });

  /*
   * Busca novamente apenas para obter
   * o syncToken.
   */

  const response = await calendar.events.list({
    calendarId: config.calendarId,

    timeMin: inicio.toISOString(),

    timeMax: agora.toISOString(),

    singleEvents: true,

    maxResults: 1,
  });

  return {
    events: eventos,

    syncToken: response.data.nextSyncToken || null,
  };
}

async function sincronizacaoIncremental(syncToken) {
  const calendar = obterCalendar();

  const eventos = [];

  let pageToken;

  let novoSyncToken = syncToken;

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

module.exports = {
  sincronizacaoInicial,
  sincronizacaoIncremental,
};
