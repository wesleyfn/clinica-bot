const { normalizarNome, normalizarTelefone } = require("./normalize");
const { compararPaciente } = require("./ai");
const { config } = require("./config");
const { novoId } = require("./store");

/**
 * Calcula uma similaridade simples entre dois nomes.
 */
function similaridadeNome(a, b) {
  const x = normalizarNome(a);
  const y = normalizarNome(b);

  if (!x || !y) {
    return 0;
  }

  if (x === y) {
    return 1;
  }

  const palavrasA = new Set(x.split(" "));
  const palavrasB = new Set(y.split(" "));

  let iguais = 0;

  for (const palavra of palavrasA) {
    if (palavrasB.has(palavra)) {
      iguais++;
    }
  }

  return iguais / Math.max(palavrasA.size, palavrasB.size);
}

/**
 * Procura pacientes que podem ser
 * o mesmo paciente do registro atual.
 */
function encontrarCandidatos(db, registro) {
  const telefone = normalizarTelefone(registro.phone);

  const nome = normalizarNome(registro.name);

  return db.patients

    .map((paciente) => {
      const telefonePaciente = normalizarTelefone(paciente.phone);

      const telefoneIgual = Boolean(
        telefone && telefonePaciente && telefone === telefonePaciente,
      );

      const nomeScore = similaridadeNome(nome, paciente.name);

      return {
        paciente,
        telefoneIgual,
        nomeScore,
        score: telefoneIgual ? 1 : nomeScore,
      };
    })

    .filter((item) => {
      return item.telefoneIgual || item.nomeScore >= config.reviewThreshold;
    })

    .sort((a, b) => b.score - a.score)

    .slice(0, 5);
}

/**
 * Resolve a qual paciente um evento pertence.
 */
async function resolverPaciente(db, registro, evento) {
  if (!registro) {
    throw new Error(`Registro da IA inexistente para o evento ${evento.id}`);
  }

  /*
   * Se a IA determinou que isso NÃO é paciente,
   * simplesmente ignoramos o evento.
   */
  if (registro.isPatient === false) {
    return {
      ignored: true,
      reason: "not_a_patient",
    };
  }

  const telefone = normalizarTelefone(registro.phone);

  const nome = normalizarNome(registro.name);

  /*
   * =====================================================
   * 1. TELEFONE EXATO
   * =====================================================
   */

  if (telefone) {
    const pacientePorTelefone = db.patients.find((paciente) => {
      return normalizarTelefone(paciente.phone) === telefone;
    });

    if (pacientePorTelefone) {
      if (!pacientePorTelefone.phone) {
        pacientePorTelefone.phone = telefone;
      }

      pacientePorTelefone.updatedAt = new Date().toISOString();

      return {
        patient: pacientePorTelefone,
        method: "phone",
      };
    }
  }

  /*
   * =====================================================
   * 2. NOME EXATO
   * =====================================================
   */

  if (nome) {
    const pacientePorNome = db.patients.find((paciente) => {
      return normalizarNome(paciente.name) === nome;
    });

    if (pacientePorNome) {
      if (!pacientePorNome.phone && telefone) {
        pacientePorNome.phone = telefone;
      }

      pacientePorNome.updatedAt = new Date().toISOString();

      return {
        patient: pacientePorNome,
        method: "name",
      };
    }
  }

  /*
   * =====================================================
   * 3. CANDIDATOS + IA
   * =====================================================
   */

  const candidatos = encontrarCandidatos(db, registro);

  if (candidatos.length > 0) {
    const resultadoIA = await compararPaciente(
      registro,

      candidatos.map((candidato) => ({
        id: candidato.paciente.id,
        name: candidato.paciente.name,
        phone: candidato.paciente.phone,
        similarity: candidato.score,
      })),
    );

    /*
     * =================================================
     * IA TEM CERTEZA SUFICIENTE
     * =================================================
     */

    if (
      resultadoIA.samePatient &&
      resultadoIA.patientId &&
      Number(resultadoIA.confidence || 0) >= config.aiThreshold
    ) {
      const paciente = db.patients.find(
        (paciente) => paciente.id === resultadoIA.patientId,
      );

      if (paciente) {
        if (!paciente.phone && telefone) {
          paciente.phone = telefone;
        }

        paciente.updatedAt = new Date().toISOString();

        /*
         * CORREÇÃO:
         *
         * Era:
         *
         * patient
         *
         * Mas a variável existente
         * é "paciente".
         */

        return {
          patient: paciente,
          method: "ai",
          confidence: resultadoIA.confidence,
        };
      }
    }

    /*
     * =================================================
     * IA NÃO TEM CERTEZA
     * =================================================
     *
     * Não criamos outro paciente.
     * Mandamos para revisão.
     */

    return {
      review: {
        id: novoId("review", db.reviews),
        eventId: evento.id,
        eventTitle: evento.summary,
        observed: registro,
        candidates: candidatos.map((candidato) => ({
          id: candidato.paciente.id,
          name: candidato.paciente.name,
          phone: candidato.paciente.phone,
          similarity: candidato.score,
        })),
        aiResult: resultadoIA,
        createdAt: new Date().toISOString(),
      },
    };
  }

  /*
   * =====================================================
   * 4. NENHUM CANDIDATO
   * =====================================================
   *
   * Criamos um paciente novo.
   */

  if (!registro.name) {
    return {
      review: {
        id: novoId("review", db.reviews),
        eventId: evento.id,
        eventTitle: evento.summary,
        observed: registro,
        candidates: [],
        aiResult: null,
        reason: "patient_without_name",
        createdAt: new Date().toISOString(),
      },
    };
  }

  /*
   * =====================================================
   * NOVO PACIENTE
   * =====================================================
   */

  const novoPaciente = {
    id: novoId("patient", db.patients),
    name: registro.name.trim(),
    phone: telefone,
    aliases: [registro.name.trim()],
    phoneAliases: telefone ? [telefone] : [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  db.patients.push(novoPaciente);

  /*
   * CORREÇÃO IMPORTANTE:
   *
   * Paciente novo NÃO foi identificado
   * pela IA.
   *
   * Portanto:
   *
   * method: "new"
   *
   * e NÃO usamos resultadoIA aqui.
   */

  return {
    patient: novoPaciente,
    method: "new",
  };
}

module.exports = {
  resolverPaciente,
};
