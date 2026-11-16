const PASSWORD_KEY = "hansom-order-tool:excel-password";

export function loadExcelPassword(getStorage = () => window.localStorage): string {
  try {
    return getStorage().getItem(PASSWORD_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveExcelPassword(
  password: string,
  getStorage = () => window.localStorage,
) {
  try {
    const storage = getStorage();
    if (password) storage.setItem(PASSWORD_KEY, password);
    else storage.removeItem(PASSWORD_KEY);
  } catch {
    // 저장이 차단되어도 현재 탭에서는 입력한 암호로 작업을 계속합니다.
  }
}
