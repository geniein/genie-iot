// Run this verifier from a trusted location, independent of the downloaded tarball.
import fs from "node:fs";
import {createPrivateKey,createPublicKey,createSign,createVerify} from "node:crypto";
const [mode,file,keyFile]=process.argv.slice(2);
if(!["sign","verify"].includes(mode)||!keyFile) throw Error("sign|verify ARCHIVE KEY_PEM");
const signing=mode==="sign";
if(signing && (fs.lstatSync(keyFile).mode&0o077 || !fs.lstatSync(keyFile).isFile())) throw Error("Private key permissions");
const key=(signing?createPrivateKey:createPublicKey)(fs.readFileSync(keyFile));
if(key.asymmetricKeyType!=="rsa"||key.asymmetricKeyDetails.modulusLength<3072) throw Error("RSA 3072+ required");
const stream=signing?createSign("sha256"):createVerify("sha256");
for await(const chunk of fs.createReadStream(file)) stream.update(chunk);
if(signing) fs.writeFileSync(file+".sig",stream.sign(key),{flag:"wx"});
else if(!stream.verify(key,fs.readFileSync(file+".sig"))) throw Error("Invalid archive signature");
console.log(signing?"Signed":"Verified",file);
