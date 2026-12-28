// ZIP and PNG use the same polynomial. Node 22.0 and 22.1 do not expose zlib.crc32.
const crcTable = Uint32Array.from({ length: 256 }, (_, seed) => {
    let crc = seed;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    return crc;
});

export function crc32(bytes,previous=0) {
    let crc=previous^0xffffffff;
    for (let i=0;i<bytes.length;i++) crc = (crc>>>8)^crcTable[(crc^bytes[i])&255];
    return (crc^0xffffffff)>>>0;
}
