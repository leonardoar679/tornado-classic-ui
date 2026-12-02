/**
 * The pool's commitment Merkle tree (height 23, Nova Poseidon, empty leaf ZERO_VALUE).
 * Leaves and nodes are decimal strings, as fixed-merkle-tree compares them by value.
 */
import { MerkleTree } from 'fixed-merkle-tree'

import { NOVA_MERKLE_TREE_HEIGHT, NOVA_ZERO_VALUE } from './constants.js'
import { poseidon } from './poseidon.js'

export const hashLeftRight = (left, right) => poseidon([BigInt(left), BigInt(right)]).toString()

/** Leaf value as stored in the tree, from a 0x-hex or decimal commitment. */
export const toLeaf = (commitment) => BigInt(commitment).toString()

/**
 * @param {Array<{index: number, commitment: string}>} commitments sorted by index, starting at 0
 */
export function buildTree(commitments) {
  assertContiguous(commitments, 0)
  return new MerkleTree(
    NOVA_MERKLE_TREE_HEIGHT,
    commitments.map((c) => toLeaf(c.commitment)),
    { hashFunction: hashLeftRight, zeroElement: NOVA_ZERO_VALUE.toString() }
  )
}

export const serializeTree = (tree) => tree.serialize()
export const deserializeTree = (data) => MerkleTree.deserialize(data, hashLeftRight)

/** Throws unless the commitments are exactly indices start, start+1, ... */
export function assertContiguous(commitments, start) {
  commitments.forEach((c, i) => {
    if (c.index !== start + i) {
      throw new Error(`Nova events are incomplete: expected leaf ${start + i}, got ${c.index}`)
    }
  })
}

/** Appends new commitments (sorted, continuing at tree.elements.length). */
export function extendTree(tree, commitments) {
  assertContiguous(commitments, tree.elements.length)
  if (commitments.length) {
    tree.bulkInsert(commitments.map((c) => toLeaf(c.commitment)))
  }
  return tree
}

export const rootHex = (tree) => '0x' + BigInt(tree.root).toString(16).padStart(64, '0')
