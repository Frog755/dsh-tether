"""Optional independent QR round-trip check. Requires numpy and zxing-cpp."""
import json
from pathlib import Path
import subprocess
import numpy as np
import zxingcpp

caps = [17,32,53,78,106,134,154,192,230,271,321,367,425,458,520,586,644,718,792,858]
payloads = ['a' * n for n in caps] + [
    'dshnative://pair?v=1&url=https%3A%2F%2Fexample.test&code=12345678&id=' + 'x'*120
    + '&lan=https%3A%2F%2Flan.test&relay=https%3A%2F%2Frelay.test&pin=' + 'a'*64,
]
js = """import {encodeQrMatrix} from './qrcode-svg.js'
import {readFileSync} from 'node:fs'
console.log(JSON.stringify(JSON.parse(readFileSync(0,'utf8')).map(p => encodeQrMatrix(p).map(row => Array.from(row)))))"""
matrices = json.loads(subprocess.check_output(
    ['node','--input-type=module','-e',js], input=json.dumps(payloads), text=True,
    cwd=Path(__file__).resolve().parent.parent))
for i, (payload, mat) in enumerate(zip(payloads, matrices)):
    if i < len(caps):
        assert len(mat) == 21 + i*4
    for scale in [3, 6]:
        pixels = np.pad(np.array(mat, dtype=np.uint8),4).repeat(scale,0).repeat(scale,1)
        result = zxingcpp.read_barcode(255 - 255*pixels)
        assert result and result.text == payload, (i+1, scale)
print('QR V1-V20 capacity and multi-route URI decoded at two scales')
