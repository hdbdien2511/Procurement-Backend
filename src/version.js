// git archive thay chuỗi này bằng commit và ngày của gói đem lên VM.
const raw = '$Format:%h %cs$';
module.exports = { version: raw.startsWith('$') ? 'không rõ' : raw };
