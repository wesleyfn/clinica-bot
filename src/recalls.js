const { config } = require("./config");

const { novoId } = require("./store");

function subtrairMeses(data, meses) {
  const resultado = new Date(data);

  const dia = resultado.getDate();

  resultado.setDate(1);

  resultado.setMonth(resultado.getMonth() - meses);

  const ultimoDia = new Date(
    resultado.getFullYear(),
    resultado.getMonth() + 1,
    0,
  ).getDate();

  resultado.setDate(Math.min(dia, ultimoDia));

  return resultado;
}

function obterUltimasVisitas(db) {
  const mapa = new Map();

  for (const visita of db.visits) {
    if (visita.cancelled) {
      continue;
    }

    const atual = mapa.get(visita.patientId);

    if (!atual || visita.date > atual.date) {
      mapa.set(visita.patientId, visita);
    }
  }

  return mapa;
}

function pacientesParaLembrar(db, hoje = new Date()) {
  const limite = subtrairMeses(hoje, config.monthsWithoutVisit)
    .toISOString()
    .substring(0, 10);

  const ultimas = obterUltimasVisitas(db);

  return (
    db.patients

      .map((paciente) => ({
        patient: paciente,

        visit: ultimas.get(paciente.id),
      }))

      .filter((item) => item.visit)

      .filter((item) => item.visit.date <= limite)

      /*
       * AQUI está a regra principal:
       *
       * mesma visita de referência
       * não pode gerar outro recall.
       */

      .filter(
        (item) =>
          !db.recalls.some(
            (recall) =>
              recall.patientId === item.patient.id &&
              recall.referenceVisitId === item.visit.id,
          ),
      )

      .sort((a, b) => a.visit.date.localeCompare(b.visit.date))
  );
}

function registrarRecalls(db, pacientes) {
  const agora = new Date().toISOString();

  for (const item of pacientes) {
    db.recalls.push({
      id: novoId("recall", db.recalls),
      patientId: item.patient.id,
      referenceVisitId: item.visit.id,
      referenceVisitDate: item.visit.date,
      remindedAt: agora,
    });
  }
}

module.exports = {
  pacientesParaLembrar,
  registrarRecalls,
};
