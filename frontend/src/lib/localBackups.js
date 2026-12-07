const DATABASE_NAME = "lokal-militar-local-backups";
const STORE_NAME = "settings";
const DIRECTORY_KEY = "backup-directory";

const openDatabase = () => new Promise((resolve, reject) => {
  if (!("indexedDB" in window)) {
    reject(new Error("Este navegador não permite guardar a pasta de backup"));
    return;
  }
  const request = window.indexedDB.open(DATABASE_NAME, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error("Não foi possível abrir as configurações locais"));
});

const readDirectoryHandle = async () => {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(DIRECTORY_KEY);
    request.onsuccess = () => {
      database.close();
      resolve(request.result || null);
    };
    request.onerror = () => {
      database.close();
      reject(request.error || new Error("Não foi possível ler a pasta de backup"));
    };
  });
};

const writeDirectoryHandle = async (handle) => {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(handle, DIRECTORY_KEY);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("Não foi possível salvar a pasta escolhida"));
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error || new Error("Não foi possível salvar a pasta escolhida"));
    };
  });
};

const downloadWithBrowser = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const supportsBackupDirectoryPicker = () =>
  typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";

export const chooseBackupDirectory = async () => {
  if (!supportsBackupDirectoryPicker()) {
    throw new Error("A escolha de pasta exige um navegador compatível, como Chrome ou Edge");
  }
  const handle = await window.showDirectoryPicker({ mode: "readwrite" });
  const permission = await handle.requestPermission({ mode: "readwrite" });
  if (permission !== "granted") {
    throw new Error("Permissão de gravação negada para a pasta escolhida");
  }
  await writeDirectoryHandle(handle);
  return handle.name;
};

export const getBackupDirectoryName = async () => {
  const handle = await readDirectoryHandle();
  return handle?.name || "";
};

export const clearBackupDirectory = async () => {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(DIRECTORY_KEY);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("Não foi possível remover a pasta escolhida"));
    };
  });
};

export const saveBackupBlob = async (blob, filename) => {
  let handle;
  try {
    handle = await readDirectoryHandle();
  } catch (error) {
    downloadWithBrowser(blob, filename);
    return { destination: "downloads", warning: error.message };
  }

  if (!handle) {
    downloadWithBrowser(blob, filename);
    return { destination: "downloads" };
  }

  try {
    const permission = await handle.queryPermission({ mode: "readwrite" });
    if (permission !== "granted") {
      downloadWithBrowser(blob, filename);
      return {
        destination: "downloads",
        warning: "A permissão da pasta expirou; selecione-a novamente nas Configurações.",
      };
    }

    try {
      await handle.getFileHandle(filename);
      return { destination: "folder", alreadyExists: true, folderName: handle.name, filename };
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
    }

    const fileHandle = await handle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
    return { destination: "folder", folderName: handle.name };
  } catch (error) {
    downloadWithBrowser(blob, filename);
    return {
      destination: "downloads",
      warning: `Não foi possível gravar na pasta escolhida (${error.message}); o navegador iniciou o download padrão.`,
    };
  }
};

export const downloadCurrentBackup = async (api, day) => {
  const { data } = await api.get("/dashboard/backups/export", { responseType: "blob" });
  const filename = `lokal-militar-backup-${day}.zip`;
  return saveBackupBlob(data, filename);
};

export const formatBackupDestination = (result) => {
  if (result.alreadyExists) {
    return `O arquivo "${result.filename}" já existe em "${result.folderName}" e não foi sobrescrito.`;
  }
  if (result.destination === "folder") {
    return `Backup salvo na pasta "${result.folderName}".`;
  }
  return result.warning
    ? `O backup foi enviado para o download do navegador. ${result.warning}`
    : "O backup foi enviado para o download do navegador.";
};
