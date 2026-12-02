/**
 * Tornado Cash Nova (tornado-pool) on Gnosis Chain.
 * Addresses checked on-chain on 2026-12-01: the pool proxy reports exactly these
 * verifiers, token, bridge and L1 unwrapper.
 */
export const NOVA_CHAIN_ID = 100 // Gnosis Chain
export const NOVA_L1_CHAIN_ID = 1 // Ethereum, the bridged side

export const NOVA_POOL = '0xD692Fd2D0b2Fbd2e52CFa5B5b9424bC981C30696'
export const NOVA_POOL_DEPLOY_BLOCK = 19097755

// Ethereum-side Omnibridge router: wraps ETH, bridges it into the pool, unwraps L1 withdrawals
export const NOVA_L1_UNWRAPPER = '0x3F615bA21Bc6Cc5D4a6D798c5950cc5c42937fbd'

export const NOVA_WETH = {
  1: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  100: '0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1'
}

export const NOVA_MERKLE_TREE_HEIGHT = 23
// keccak256("tornado") % FIELD_SIZE, the pool's empty leaf (MerkleTreeWithHistory.ZERO_VALUE)
export const NOVA_ZERO_VALUE = 21663839004416932945382355908790599225266501822907911457504978515578255421292n
export const FIELD_SIZE = 21888242871839275222246405745257275088548364400416034343698204186575808495617n

// Circuits support 2 or 16 inputs and always 2 outputs
export const NOVA_INPUT_COUNTS = [2, 16]

// Exact text the original Nova app asks users to sign: the same wallet signs the
// same message, so existing Nova users unlock the same account here.
export const NOVA_SIGN_MESSAGE =
  'Sign this message to generate your TornadoCash Nova Privacy Key. This key lets the application decrypt your balance in TornadoCash Nova.\n\nIMPORTANT: Only sign this message if you trust the application.'

// Gas limits are estimated per transaction and raised by this margin. The original app's
// fixed 310k for an Ethereum deposit is no longer enough (a simulated deposit reverts with
// it), so fixed values only serve as fallbacks on Gnosis, where gas is cheap.
export const NOVA_GAS_MARGIN_PERCENT = 125n
export const NOVA_GAS_LIMIT_FALLBACK = { TRANSACT: 2200000n, APPROVE: 100000n }

export const withGasMargin = (estimate) => (BigInt(estimate) * NOVA_GAS_MARGIN_PERCENT) / 100n
