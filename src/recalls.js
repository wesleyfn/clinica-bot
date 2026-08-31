const { config } = require("./config");
const { novoId } = require("./store");
const { normalizarTelefone } = require("./normalize");

/**
 * Retorna os 8 últimos dígitos do telefone.
 *
 * DDI, DDD e nono dígito são ignorados.
 */
function ultimosOito(telefone) {
  const numero = normalizarTelefone(telefone);

  if (!numero || numero.length < 8) {
    return null;
  }

  return numero.slice(-8);
}

/**
 * Subtrai meses de uma data.
 */
function subtrairMeses(data, meses) {
  const resultado = new Date(data);

  const diaOriginal = resultado.getDate();

  resultado.setDate(1);
  resultado.setMonth(resultado.getMonth() - meses);

  const ultimoDiaDoMes = new Date(
    resultado.getFullYear(),
    resultado.getMonth() + 1,
    0,
  ).getDate();

  resultado.setDate(Math.min(diaOriginal, ultimoDiaDoMes));

  return resultado;
}

/**
 * Descobre a última visita válida de cada paciente.
 */
function obterUltimasVisitas(db) {
  const mapa = new Map();

  for (const visita of db.visits) {
    if (!visita || !visita.patientId) {
      continue;
    }

    /*
     * Visitas canceladas não contam.
     */
    if (visita.cancelled || visita.colorId === "11") {
      continue;
    }

    if (!visita.date) {
      continue;
    }

    const atual = mapa.get(visita.patientId);

    if (!atual || visita.date > atual.date) {
      mapa.set(visita.patientId, visita);
    }
  }

  return mapa;
}

/**
 * Agrupa pacientes pelo telefone.
 *
 * Pessoas com os mesmos 8 últimos dígitos
 * pertencem ao mesmo grupo de WhatsApp.
 */
function agruparPorTelefone(db, ultimasVisitas) {
  const grupos = new Map();

  for (const paciente of db.patients) {
    if (!paciente.phone) {
      continue;
    }

    const telefone = normalizarTelefone(paciente.phone);

    const chave = ultimosOito(telefone);

    if (!chave) {
      continue;
    }

    if (!grupos.has(chave)) {
      grupos.set(chave, {
        key: chave,
        phone: telefone,
        patients: [],
      });
    }

    const grupo = grupos.get(chave);

    const visita = ultimasVisitas.get(paciente.id);

    grupo.patients.push({
      patient: paciente,
      visit: visita || null,
    });

    /*
     * Mantém o telefone mais completo.
     */
    if (telefone.length > grupo.phone.length) {
      grupo.phone = telefone;
    }
  }

  return [...grupos.values()];
}

/**
 * Descobre o último recall registrado para o grupo.
 *
 * Retorna null se nunca houve recall.
 */
function obterUltimoRecall(db, grupo) {
  const recalls = db.recalls.filter((recall) => {
    /*
     * Banco novo:
     */
    if (recall.groupKey) {
      return recall.groupKey === grupo.key;
    }

    /*
     * Compatibilidade com banco antigo:
     */
    if (recall.patientId) {
      return grupo.patients.some(
        (item) => item.patient.id === recall.patientId,
      );
    }

    /*
     * Compatibilidade com recalls
     * que possuem patientIds.
     */
    if (Array.isArray(recall.patientIds)) {
      return grupo.patients.some((item) =>
        recall.patientIds.includes(item.patient.id),
      );
    }

    return false;
  });

  if (recalls.length === 0) {
    return null;
  }

  /*
   * Pega o recall mais recente.
   */
  recalls.sort((a, b) => {
    const dataA = a.remindedAt || a.createdAt || "";

    const dataB = b.remindedAt || b.createdAt || "";

    return dataB.localeCompare(dataA);
  });

  return recalls[0];
}

/**
 * Verifica se o grupo já foi lembrado
 * DEPOIS da sua última visita.
 *
 * Essa é a regra mais importante do sistema.
 *
 * Exemplo:
 *
 * Recall:
 * 01/07/2026
 *
 * Nova visita:
 * 10/08/2026
 *
 * Resultado:
 * false
 *
 * O paciente pode entrar novamente em um
 * novo ciclo.
 */
function grupoJaFoiLembrado(db, grupo) {
  const ultimoRecall = obterUltimoRecall(db, grupo);

  if (!ultimoRecall) {
    return false;
  }

  const dataRecall = ultimoRecall.remindedAt || ultimoRecall.createdAt;

  if (!dataRecall) {
    return true;
  }

  const visitas = grupo.patients.map((item) => item.visit).filter(Boolean);

  /*
   * Já foi lembrado e não existe visita.
   *
   * Continua bloqueado.
   */
  if (visitas.length === 0) {
    return true;
  }

  const ultimaVisita = visitas.reduce((maisRecente, atual) => {
    if (!maisRecente || atual.date > maisRecente.date) {
      return atual;
    }

    return maisRecente;
  }, null);

  /*
   * NOVA VISITA DEPOIS DO RECALL.
   *
   * Começa novo ciclo.
   */
  if (ultimaVisita && ultimaVisita.date > dataRecall.substring(0, 10)) {
    return false;
  }

  /*
   * Não houve nova visita.
   */
  return true;
}

/**
 * Retorna os grupos que precisam
 * ser lembrados.
 */
function pacientesParaLembrar(db, hoje = new Date()) {
  const meses = config.monthsWithoutVisit;

  /*
   * Ex:
   *
   * 30/08/2026
   * -
   * 6 meses
   *
   * =
   *
   * 28/02/2026
   */
  const limite = subtrairMeses(hoje, meses);

  const ultimasVisitas = obterUltimasVisitas(db);

  const grupos = agruparPorTelefone(db, ultimasVisitas);

  const gruposParaLembrar = [];

  for (const grupo of grupos) {
    /*
     * Não conseguimos enviar WhatsApp
     * sem telefone.
     */
    if (!grupo.phone) {
      continue;
    }

    /*
     * Se já recebeu recall e não houve
     * uma nova visita depois dele,
     * não envia novamente.
     */
    if (grupoJaFoiLembrado(db, grupo)) {
      continue;
    }

    /*
     * Precisamos de pelo menos uma visita
     * válida para calcular o tempo.
     */
    const pessoasComVisita = grupo.patients.filter((item) => item.visit);

    if (pessoasComVisita.length === 0) {
      continue;
    }

    /*
     * Pega a pessoa com a visita
     * mais antiga.
     *
     * Se:
     *
     * João  → 2026-07-01
     * Maria → 2026-01-10
     *
     * o grupo entra no recall por Maria.
     */
    const pessoaMaisAntiga = pessoasComVisita.reduce((maisAntiga, atual) => {
      if (!maisAntiga || atual.visit.date < maisAntiga.visit.date) {
        return atual;
      }

      return maisAntiga;
    }, null);

    if (!pessoaMaisAntiga) {
      continue;
    }

    /*
     * Ainda não completou os 6 meses.
     */
    if (pessoaMaisAntiga.visit.date > limite.toISOString().substring(0, 10)) {
      continue;
    }

    /*
     * Está elegível.
     */
    gruposParaLembrar.push({
      groupKey: grupo.key,

      phone: grupo.phone,

      patients: grupo.patients.map((item) => ({
        id: item.patient.id,

        name: item.patient.name,

        phone: item.patient.phone,

        visit: item.visit,
      })),

      /*
       * A visita mais antiga é usada
       * como referência do recall.
       */
      visit: pessoaMaisAntiga.visit,

      referencePatientId: pessoaMaisAntiga.patient.id,
    });
  }

  /*
   * Mais antigos primeiro.
   */
  gruposParaLembrar.sort((a, b) => a.visit.date.localeCompare(b.visit.date));

  return gruposParaLembrar;
}

/**
 * Registra que o relatório foi enviado
 * com sucesso.
 */
function registrarRecalls(db, grupos) {
  const agora = new Date().toISOString();

  for (const grupo of grupos) {
    /*
     * Segurança contra duplicação.
     */
    if (grupoJaFoiLembrado(db, grupo)) {
      continue;
    }

    db.recalls.push({
      id: novoId("recall", db.recalls),

      /*
       * Identidade do grupo.
       */
      groupKey: grupo.groupKey,

      phone: grupo.phone,

      /*
       * Paciente que estava há mais
       * tempo sem visita.
       */
      referencePatientId: grupo.referencePatientId,

      referenceVisitId: grupo.visit.id,

      referenceVisitDate: grupo.visit.date,

      /*
       * Todos os pacientes daquele telefone.
       */
      patientIds: grupo.patients.map((p) => p.id),

      remindedAt: agora,
    });
  }
}

module.exports = {
  pacientesParaLembrar,
  registrarRecalls,

  obterUltimasVisitas,
  agruparPorTelefone,
  grupoJaFoiLembrado,
  obterUltimoRecall,
  subtrairMeses,
  ultimosOito,
};
