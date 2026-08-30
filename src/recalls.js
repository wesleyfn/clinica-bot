const { config } = require("./config");
const { novoId } = require("./store");
const {
  normalizarTelefone,
  telefonesEquivalentes,
} = require("./normalize");

/**
 * Retorna os 8 últimos dígitos de um telefone.
 *
 * DDI e DDD podem aparecer ou desaparecer na agenda.
 * Para recalls, os 8 últimos dígitos são a identidade
 * principal do número.
 */
function ultimosOito(telefone) {
  const numero = normalizarTelefone(telefone);

  if (!numero || numero.length < 8) {
    return null;
  }

  return numero.slice(-8);
}

/**
 * Subtrai uma quantidade de meses de uma data.
 *
 * Exemplo:
 * 29/08/2026 - 6 meses = 28/02/2026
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

  resultado.setDate(
    Math.min(diaOriginal, ultimoDiaDoMes),
  );

  return resultado;
}

/**
 * Descobre a última visita válida de cada paciente.
 *
 * db.visits só recebe visitas que passaram pelas regras
 * de presença do bot.js, portanto não precisamos pedir
 * novamente para a IA decidir se foi visita.
 */
function obterUltimasVisitas(db) {
  const mapa = new Map();

  for (const visita of db.visits) {
    if (!visita || !visita.patientId) {
      continue;
    }

    // Segurança adicional.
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
 * A chave do grupo são os 8 últimos dígitos.
 *
 * Exemplo:
 *
 * João  -> 557388656730
 * Maria -> 7388656730
 *
 * Grupo:
 *
 * 388656730? NÃO:
 * Os 8 últimos precisam ser exatamente iguais.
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
     * Preferimos guardar o número mais completo.
     *
     * Ex:
     * 7388656730
     * 557388656730
     *
     * O segundo é melhor para enviar pelo WhatsApp.
     */
    if (telefone.length > grupo.phone.length) {
      grupo.phone = telefone;
    }
  }

  return [...grupos.values()];
}

/**
 * Verifica se um grupo já foi lembrado anteriormente.
 *
 * Compatibilidade com banco antigo:
 *
 * - Novo sistema: recall.groupKey
 * - Banco antigo: recall.patientId
 *
 * Assim, se João já recebeu recall e posteriormente
 * Maria aparecer com o mesmo telefone, Maria não gera
 * outro recall.
 */
function grupoJaFoiLembrado(db, grupo) {
  return db.recalls.some((recall) => {
    /*
     * Formato novo.
     */
    if (recall.groupKey) {
      return recall.groupKey === grupo.key;
    }

    /*
     * Formato antigo.
     *
     * Se qualquer paciente desse grupo já foi lembrado,
     * consideramos o grupo lembrado.
     */
    if (recall.patientId) {
      return grupo.patients.some(
        (item) => item.patient.id === recall.patientId,
      );
    }

    return false;
  });
}

/**
 * Retorna os grupos que precisam ser lembrados.
 *
 * REGRA:
 *
 * Se QUALQUER pessoa que utiliza aquele telefone estiver
 * há 6 meses ou mais sem visita, o grupo inteiro será
 * lembrado junto.
 *
 * Isso atende:
 *
 * João
 * Maria
 * João e Maria
 *
 * usando o mesmo número.
 */
function pacientesParaLembrar(
  db,
  hoje = new Date(),
) {
  const meses = config.monthsWithoutVisit;

  const limite = subtrairMeses(
    hoje,
    meses,
  );

  const ultimasVisitas = obterUltimasVisitas(db);

  const grupos = agruparPorTelefone(
    db,
    ultimasVisitas,
  );

  const gruposParaLembrar = [];

  for (const grupo of grupos) {
    /*
     * Não conseguimos enviar WhatsApp sem telefone.
     */
    if (!grupo.phone) {
      continue;
    }

    /*
     * Grupo já lembrado anteriormente?
     *
     * A secretária só lembra uma vez.
     */
    if (grupoJaFoiLembrado(db, grupo)) {
      continue;
    }

    const pessoasComVisita = grupo.patients.filter(
      (item) => item.visit,
    );

    /*
     * Se nenhuma pessoa possui visita válida,
     * não temos como saber se houve atendimento.
     */
    if (pessoasComVisita.length === 0) {
      continue;
    }

    /*
     * Descobre a pessoa mais antiga do grupo.
     *
     * Se:
     *
     * João  -> 2026-07-01
     * Maria -> 2025-10-10
     *
     * o grupo deve ser lembrado porque Maria está atrasada.
     */
    const pessoaMaisAntiga =
      pessoasComVisita.reduce(
        (maisAntiga, atual) => {
          if (
            !maisAntiga ||
            atual.visit.date < maisAntiga.visit.date
          ) {
            return atual;
          }

          return maisAntiga;
        },
        null,
      );

    if (!pessoaMaisAntiga) {
      continue;
    }

    /*
     * Ainda não completou os 6 meses.
     */
    if (pessoaMaisAntiga.visit.date > limite.toISOString().substring(0, 10)) {
      continue;
    }

    gruposParaLembrar.push({
      groupKey: grupo.key,

      phone: grupo.phone,

      patients: grupo.patients.map(
        (item) => ({
          id: item.patient.id,
          name: item.patient.name,
          phone: item.patient.phone,
          visit: item.visit,
        }),
      ),

      /*
       * A data usada no relatório é a mais antiga
       * do grupo.
       */
      visit: pessoaMaisAntiga.visit,

      referencePatientId:
        pessoaMaisAntiga.patient.id,
    });
  }

  /*
   * Mais antigos primeiro.
   */
  gruposParaLembrar.sort(
    (a, b) =>
      a.visit.date.localeCompare(
        b.visit.date,
      ),
  );

  return gruposParaLembrar;
}

/**
 * Registra que os grupos foram enviados para a secretária.
 *
 * UM registro por grupo de telefone.
 *
 * Isso é importante:
 *
 * João + Maria
 *
 * gera:
 *
 * 1 recall
 *
 * e não:
 *
 * 2 recalls
 */
function registrarRecalls(db, grupos) {
  const agora = new Date().toISOString();

  for (const grupo of grupos) {
    /*
     * Segurança para não duplicar caso a função seja
     * chamada novamente.
     */
    if (grupoJaFoiLembrado(db, grupo)) {
      continue;
    }

    db.recalls.push({
      id: novoId(
        "recall",
        db.recalls,
      ),

      /*
       * NOVA REGRA:
       * o recall pertence ao grupo de telefone.
       */
      groupKey: grupo.groupKey,

      phone: grupo.phone,

      /*
       * Mantemos referencePatientId para saber
       * quem estava mais atrasado.
       */
      referencePatientId:
        grupo.referencePatientId,

      referenceVisitId:
        grupo.visit.id,

      referenceVisitDate:
        grupo.visit.date,

      /*
       * Mantemos também os pacientes envolvidos.
       */
      patientIds: grupo.patients.map(
        (p) => p.id,
      ),

      remindedAt: agora,
    });
  }
}

module.exports = {
  pacientesParaLembrar,
  registrarRecalls,

  // Exportados para facilitar testes.
  obterUltimasVisitas,
  agruparPorTelefone,
  grupoJaFoiLembrado,
  subtrairMeses,
  ultimosOito,
};