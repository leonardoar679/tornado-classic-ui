/**
 * Poseidon as used by Tornado Nova: the circuits and the pool's on-chain hasher
 * (0x94c92f096437ab9958fc0a37f09348f30389ae79 on Gnosis) were built from
 * tornadocash/circomlib@d20d534, whose Poseidon uses 8 full and 35 partial rounds
 * with its own constants. It differs from circomlibjs' Poseidon, which must not be
 * used for Nova.
 *
 * Port of that commit's src/poseidon.js (GPL-3.0); poseidonConstants.json is its
 * poseidon_constants.json, unchanged. Supports 1 to 4 inputs.
 */
import constants from './poseidonConstants.json'
import { FIELD_SIZE } from './constants.js'

const N_ROUNDS_F = 8
const N_ROUNDS_P = 35

let C
let M

function loadConstants() {
  if (!C) {
    C = constants.C.map((row) => row.map((v) => BigInt(v)))
    M = constants.M.map((matrix) => matrix.map((row) => row.map((v) => BigInt(v))))
  }
}

const reduce = (value) => ((BigInt(value) % FIELD_SIZE) + FIELD_SIZE) % FIELD_SIZE

function pow5(a) {
  const a2 = (a * a) % FIELD_SIZE
  return (((a2 * a2) % FIELD_SIZE) * a) % FIELD_SIZE
}

/** @param {Array<bigint|number|string>} inputs @returns {bigint} */
export function poseidon(inputs) {
  if (inputs.length < 1 || inputs.length > 4) {
    throw new Error('poseidon supports 1 to 4 inputs')
  }
  loadConstants()

  const t = inputs.length + 1
  const c = C[t - 2]
  const m = M[t - 2]
  let state = [...inputs.map(reduce), 0n]

  for (let r = 0; r < N_ROUNDS_F + N_ROUNDS_P; r++) {
    state = state.map((a, i) => (a + c[r * t + i]) % FIELD_SIZE)

    if (r < N_ROUNDS_F / 2 || r >= N_ROUNDS_F / 2 + N_ROUNDS_P) {
      state = state.map(pow5)
    } else {
      state[0] = pow5(state[0])
    }

    // no matrix multiplication in the last round
    if (r < N_ROUNDS_F + N_ROUNDS_P - 1) {
      state = state.map((_, i) => state.reduce((acc, a, j) => (acc + m[j][i] * a) % FIELD_SIZE, 0n))
    }
  }
  return state[0]
}

export const poseidonHash2 = (left, right) => poseidon([left, right])
