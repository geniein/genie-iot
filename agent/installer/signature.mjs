import {promisify} from "node:util";
import fs from "node:fs";
import {createPublicKey, createPrivateKey, sign, verify} from "node:crypto";

export function signFile(file, pem) {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails.modulusLength < 3072)
    throw Error("RSA signing key of at least 3072 bits required");
  const bytes = fs.readFileSync(file);
  const signature = sign("sha256", bytes, key);
  if (!verify("sha256", bytes, createPublicKey(key), signature)) throw Error("Signing failed");
  fs.writeFileSync(file + ".sig", signature);
}

export async function verifiedBytes(file, signature, publicFile) {
  const bytes = await fs.promises.readFile(file);
  const key = createPublicKey(await fs.promises.readFile(publicFile));
  if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails.modulusLength < 3072 ||
      !(await promisify(verify)("sha256", bytes, key, Buffer.from(signature, "base64"))))
    throw Error("Invalid installer signature");
  return bytes;
}
