const fs = require("fs");
const path = require("path");

const { config } = require("./config");

const arquivos = [
  "patients",
  "visits",
  "recalls",
  "reviews",
  "events",
  "state",
];

function caminho(nome) {
  return path.join(config.paths.data, `${nome}.json`);
}

function garantirBanco() {
  fs.mkdirSync(config.paths.data, {
    recursive: true,
  });

  for (const nome of arquivos) {
    const arquivo = caminho(nome);

    if (!fs.existsSync(arquivo)) {
      let valor = [];

      if (nome === "state") {
        valor = {
          setupCompleted: false,
          syncToken: null,
          lastSyncAt: null,

          /*
           * Controle do scheduler.
           */
          lastAutomaticReportDate: null,
          lastAutomaticReportAt: null,
        };
      }

      fs.writeFileSync(arquivo, JSON.stringify(valor, null, 2));
    }
  }
}

function ler(nome) {
  garantirBanco();

  return JSON.parse(fs.readFileSync(caminho(nome), "utf8"));
}

function salvar(nome, dados) {
  garantirBanco();

  const arquivo = caminho(nome);
  const temporario = `${arquivo}.tmp`;

  fs.writeFileSync(temporario, JSON.stringify(dados, null, 2));
  fs.renameSync(temporario, arquivo);
}

function carregarBanco() {
  garantirBanco();

  const state = ler("state");

  /*
   * Compatibilidade com banco antigo.
   */
  if (!Object.prototype.hasOwnProperty.call(state, "lastAutomaticReportDate")) {
    state.lastAutomaticReportDate = null;
  }

  if (!Object.prototype.hasOwnProperty.call(state, "lastAutomaticReportAt")) {
    state.lastAutomaticReportAt = null;
  }

  return {
    patients: ler("patients"),
    visits: ler("visits"),
    recalls: ler("recalls"),
    reviews: ler("reviews"),
    events: ler("events"),
    state,
  };
}

function salvarBanco(db) {
  salvar("patients", db.patients);
  salvar("visits", db.visits);
  salvar("recalls", db.recalls);
  salvar("reviews", db.reviews);
  salvar("events", db.events);
  salvar("state", db.state);
}

function novoId(prefixo, lista) {
  let maior = 0;

  for (const item of lista) {
    const match = String(item.id || "").match(/(\d+)$/);

    if (match) {
      maior = Math.max(maior, Number(match[1]));
    }
  }

  return `${prefixo}_${String(maior + 1).padStart(6, "0")}`;
}

module.exports = {
  garantirBanco,
  carregarBanco,
  salvarBanco,
  novoId,
};
