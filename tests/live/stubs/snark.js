// store/snark.js for the live checks: files come from static/ instead of over HTTP; unzipping,
// parsing and the prover setup are the same as the app's.
import fs from 'node:fs'

import Jszip from 'jszip'
import groth16 from 'websnark/src/groth16'

export async function download({ name, contentType, eventName = 'events' }) {
  const zip = await Jszip.loadAsync(fs.readFileSync(`static/${name}`))
  return zip.file(name.replace(`${eventName}/`, '').slice(0, -4)).async(contentType)
}

export const buildGroth16 = () => groth16({ wasmInitialMemory: 2000 })

export async function getTornadoKeys() {
  const [circuit, provingKey] = await Promise.all([
    download({ name: 'tornado.json.zip', contentType: 'string' }),
    download({ name: 'tornadoProvingKey.bin.zip', contentType: 'arraybuffer' })
  ])
  return { circuit: JSON.parse(circuit), provingKey }
}
