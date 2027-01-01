export async function readFile(file: File) {
  if (!file.size || file.size > 1_048_576) throw new Error('파일당 1 MiB 이내의 내용이 있는 파일을 선택하세요.');
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error('파일을 UTF-8 형식으로 저장한 뒤 다시 선택하세요.');
  }
}

export function message(error: unknown) {
  const info = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  if (typeof info === 'string') return info;
  return Array.isArray(info) ? '입력 항목과 숫자의 형식을 확인해 주세요.' : '처리 결과를 확인할 수 없습니다. 기록을 다시 불러오세요.';
}
