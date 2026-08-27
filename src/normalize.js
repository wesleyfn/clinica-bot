function normalizarNome(nome) {
  return String(nome || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizarTelefone(telefone) {
  let numero = String(telefone || "").replace(/\D/g, "");

  if (!numero) {
    return null;
  }

  /*
   * Número brasileiro local:
   *
   * 7388656730
   * 73886567301
   *
   * vira:
   *
   * 557388656730
   * 5573886567301
   */

  if (numero.length === 10 || numero.length === 11) {
    numero = `55${numero}`;
  }

  /*
   * 0055...
   */

  if (numero.startsWith("0055")) {
    numero = numero.substring(2);
  }

  return numero;
}

function telefonesEquivalentes(a, b) {
  const x = normalizarTelefone(a);
  const y = normalizarTelefone(b);

  if (!x || !y) {
    return false;
  }

  return x === y;
}

module.exports = {
  normalizarNome,
  normalizarTelefone,
  telefonesEquivalentes,
};
