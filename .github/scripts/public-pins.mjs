// Produce a candidate on stdout for human review from two previously inspected files.
import {readFileSync} from 'node:fs';
import {interfacePin} from '../../scripts/openai-interface-check.mjs';
import {priceSnapshot,termSnapshot,sha} from '../../scripts/public-contract.mjs';
import {reviewedTerms} from '../../scripts/openai-funding-contract.mjs';
import assert from 'node:assert/strict';

const read=file=>new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file));
const source=read(process.argv[2]).replaceAll('\r\n','\n').trim();
const terms=termSnapshot(read(process.argv[3]),reviewedTerms());
const prices=priceSnapshot(source);
assert(prices && prices.tables.length>=10);
assert.equal(sha(source),interfacePin().documents.pricing.sha256);
assert(Object.values(terms.checks).every(Boolean));
console.log(JSON.stringify({version:1,terms,pricingSha256:sha(source),prices}));
