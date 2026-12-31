type UploadAuthorization<T> = {
  proxy?: boolean;
  signedUrl?: string;
  publicKey?: string;
  media?: T;
  error?: string;
};

export async function uploadMedia<T>(
  endpoint: string,
  file: File,
  onProgress: (progress: number) => void,
): Promise<T> {
  const authorization = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: file.type, size: file.size }),
  });
  const result = await authorization.json().catch(() => null) as UploadAuthorization<T> | null;
  if (!authorization.ok) {
    throw new Error(authorization.status === 401 ? "Your session expired. Sign in again." : result?.error ?? "Upload failed.");
  }
  if (!result || (!result.proxy && (!result.signedUrl || !result.publicKey || !result.media))) {
    throw new Error("Upload authorization was invalid.");
  }

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const signed = !result.proxy;
    xhr.open(signed ? "PUT" : "POST", signed ? result.signedUrl! : endpoint);
    if (signed) {
      xhr.setRequestHeader("apikey", result.publicKey!);
      xhr.setRequestHeader("Authorization", `Bearer ${result.publicKey!}`);
      xhr.setRequestHeader("Content-Type", file.type);
      xhr.setRequestHeader("x-upsert", "false");
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.onabort = () => reject(new Error("Upload was cancelled."));
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        let error = "Upload failed.";
        try {
          const response = JSON.parse(xhr.responseText) as { error?: string; message?: string };
          error = response.error ?? response.message ?? error;
        } catch {
          // Storage providers may return a non-JSON error body.
        }
        reject(new Error(xhr.status === 401 ? "Your session expired. Sign in again." : error));
        return;
      }
      if (signed) {
        resolve(result.media!);
      } else {
        try {
          const response = JSON.parse(xhr.responseText) as { media?: T };
          if (!response.media) throw new Error("Upload response was invalid.");
          resolve(response.media);
        } catch {
          reject(new Error("Upload response was invalid."));
        }
      }
    };
    if (signed) xhr.send(file);
    else {
      const body = new FormData();
      body.append("file", file);
      xhr.send(body);
    }
  });
}
