const {
  formatarNomeComoCadastrado,
  normalizarNomeParaComparacao,
  normalizarTelefone,
  telefonesEquivalentes,
} = require("./normalize");
const { compararPaciente } = require("./ai");
const { config } = require("./config");
const { novoId } = require("./store");

function similaridadeNome(a, b) {
  const x = normalizarNomeParaComparacao(a);
  const y = normalizarNomeParaComparacao(b);

  if (!x || !y) return 0;
  if (x === y) return 1;

  const palavrasA = new Set(x.split(" "));
  const palavrasB = new Set(y.split(" "));

  let iguais = 0;
  for (const palavra of palavrasA) {
    if (palavrasB.has(palavra)) iguais++;
  }

  return iguais / Math.max(palavrasA.size, palavrasB.size);
}

function encontrarCandidatos(db, registro) {
  const telefone = registro.phone; // Será normalizado na comparação
  const nome = normalizarNomeParaComparacao(registro.name);

  return db.patients
    .map((paciente) => {
      const telefoneIgual = telefonesEquivalentes(telefone, paciente.phone);
      const nomeScore = similaridadeNome(nome, paciente.name);

      return {
        paciente,
        telefoneIgual,
        nomeScore,
        score: telefoneIgual ? 1 : nomeScore,
      };
    })
    .filter(
      (item) => item.telefoneIgual || item.nomeScore >= config.reviewThreshold,
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}

async function resolverPaciente(db, registro, evento) {
  if (!registro) {
    throw new Error(`Registro da IA inexistente para o evento ${evento.id}`);
  }

  if (registro.isPatient === false) {
    return { ignored: true, reason: "not_a_patient" };
  }

  const telefoneParaSalvar = normalizarTelefone(registro.phone);
  const nomeParaSalvar = formatarNomeComoCadastrado(registro.name);
  const nomeComparacao = normalizarNomeParaComparacao(registro.name);

  // 1. TELEFONE EQUIVALENTE (8 últimos dígitos)
  if (telefoneParaSalvar) {
    const pacientePorTelefone = db.patients.find((paciente) =>
      telefonesEquivalentes(paciente.phone, telefoneParaSalvar),
    );

    if (pacientePorTelefone) {
      if (!pacientePorTelefone.phone)
        pacientePorTelefone.phone = telefoneParaSalvar;
      pacientePorTelefone.updatedAt = new Date().toISOString();
      return { patient: pacientePorTelefone, method: "phone" };
    }
  }

  // 2. NOME EXATO
  if (nomeComparacao) {
    const pacientePorNome = db.patients.find(
      (paciente) =>
        normalizarNomeParaComparacao(paciente.name) === nomeComparacao,
    );

    if (pacientePorNome) {
      if (!pacientePorNome.phone && telefoneParaSalvar)
        pacientePorNome.phone = telefoneParaSalvar;
      pacientePorNome.updatedAt = new Date().toISOString();
      return { patient: pacientePorNome, method: "name" };
    }
  }

  // 3. CANDIDATOS + IA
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

    if (
      resultadoIA.samePatient &&
      resultadoIA.patientId &&
      Number(resultadoIA.confidence || 0) >= config.aiThreshold
    ) {
      const paciente = db.patients.find((p) => p.id === resultadoIA.patientId);

      if (paciente) {
        if (!paciente.phone && telefoneParaSalvar)
          paciente.phone = telefoneParaSalvar;
        paciente.updatedAt = new Date().toISOString();

        return {
          patient: paciente,
          method: "ai",
          confidence: resultadoIA.confidence,
        };
      }
    }

    return {
      review: {
        id: novoId("review", db.reviews),
        eventId: evento.id,
        eventTitle: evento.summary,
        observed: registro,
        candidates: candidatos.map((c) => ({
          id: c.paciente.id,
          name: c.paciente.name,
          phone: c.paciente.phone,
          similarity: c.score,
        })),
        aiResult: resultadoIA,
        createdAt: new Date().toISOString(),
      },
    };
  }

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

  // 4. NOVO PACIENTE
  const novoPaciente = {
    id: novoId("patient", db.patients),
    name: nomeParaSalvar,
    phone: telefoneParaSalvar,
    aliases: [nomeParaSalvar],
    phoneAliases: telefoneParaSalvar ? [telefoneParaSalvar] : [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  db.patients.push(novoPaciente);

  return { patient: novoPaciente, method: "new" };
}

module.exports = { resolverPaciente };
