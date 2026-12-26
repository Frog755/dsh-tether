import { useCallback, useEffect, useRef, useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import type { DshBridgeClient } from '../../../core/client.ts';
import type { ImageAttachment } from '../../../core/types.ts';

export const MAX_IMAGE_ATTACHMENTS = 4;
const MAX_UPLOAD_FILE_BYTES = 8 * 1024 * 1024; // Match the host limit before Base64 expansion.

function normalizeImageMime(mime?: string | null): ImageAttachment['mediaType'] {
  if (mime === 'image/png' || mime === 'image/webp' || mime === 'image/gif') return mime;
  return 'image/jpeg';
}

interface UseAttachmentsOptions {
  client: DshBridgeClient;
  sessionKey: string;
  sessionCwd?: string;
  onAppendFileRef: (relativePath: string) => void;
  onError: (msg: string) => void;
  onToast: (msg: string) => void;
}

export function useAttachments({
  client,
  sessionKey,
  sessionCwd,
  onAppendFileRef,
  onError,
  onToast,
}: UseAttachmentsOptions) {
  const [originalImage, setOriginalImage] = useState(false);
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);

  const attachmentsRef = useRef<ImageAttachment[]>(attachments);
  attachmentsRef.current = attachments;
  const epochRef = useRef(0);
  const uploadAbortRef = useRef<AbortController | null>(null);

  // Reset attachments and abort in-flight uploads on session switch.
  useEffect(() => {
    epochRef.current += 1;
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setAttachments([]);
    setUploadingFile(false);
    return () => {
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    };
  }, [sessionKey]);

  const removeAttachment = useCallback((index: number) => {
    setAttachments(prev => prev.filter((_, idx) => idx !== index));
  }, []);

  const clearAttachments = useCallback(() => {
    setAttachments([]);
  }, []);

  const replaceAttachments = useCallback((next: ImageAttachment[]) => {
    setAttachments(next.slice(0, MAX_IMAGE_ATTACHMENTS));
  }, []);

  const mergeAttachments = useCallback((incoming: ImageAttachment[]) => {
    setAttachments(prev => {
      const remaining = MAX_IMAGE_ATTACHMENTS - prev.length;
      if (remaining <= 0) return prev;
      return [...prev, ...incoming.slice(0, remaining)];
    });
  }, []);

  const handleTakePhoto = useCallback(async () => {
    if (attachmentsRef.current.length >= MAX_IMAGE_ATTACHMENTS) {
      onToast(`最多添加 ${MAX_IMAGE_ATTACHMENTS} 张图片`);
      return;
    }
    const capturedEpoch = epochRef.current;
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (capturedEpoch !== epochRef.current) return;
      if (!perm.granted) {
        onError('需要相机权限才能拍照');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        base64: true,
        quality: originalImage ? 1 : 0.72,
      });
      if (capturedEpoch !== epochRef.current) return;
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      if (!asset.base64) {
        onError('读取照片数据失败');
        return;
      }
      if (attachmentsRef.current.length >= MAX_IMAGE_ATTACHMENTS) {
        onToast(`最多添加 ${MAX_IMAGE_ATTACHMENTS} 张图片`);
        return;
      }
      const nextImg: ImageAttachment = {
        uri: asset.uri,
        mediaType: normalizeImageMime(asset.mimeType),
        data: asset.base64,
        name: asset.fileName || `photo-${Date.now()}.jpg`,
      };
      setAttachments(prev => (prev.length >= MAX_IMAGE_ATTACHMENTS ? prev : [...prev, nextImg]));
      onToast('已添加 1 张照片');
    } catch (err) {
      if (capturedEpoch !== epochRef.current) return;
      onError(err instanceof Error ? err.message : '拍照失败');
    }
  }, [onError, onToast, originalImage]);

  const handlePickMedia = useCallback(async () => {
    const remainingBefore = MAX_IMAGE_ATTACHMENTS - attachmentsRef.current.length;
    if (remainingBefore <= 0) {
      onToast(`最多添加 ${MAX_IMAGE_ATTACHMENTS} 张图片`);
      return;
    }
    const capturedEpoch = epochRef.current;
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (capturedEpoch !== epochRef.current) return;
      if (!perm.granted) {
        onError('需要相册权限才能选择图片');
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        base64: true,
        allowsMultipleSelection: true,
        selectionLimit: remainingBefore,
        quality: originalImage ? 1 : 0.72,
      });
      if (capturedEpoch !== epochRef.current) return;
      if (res.canceled || !res.assets?.length) return;
      const valid: ImageAttachment[] = [];
      for (const asset of res.assets) {
        if (!asset.base64) continue;
        valid.push({
          uri: asset.uri,
          mediaType: normalizeImageMime(asset.mimeType),
          data: asset.base64,
          name: asset.fileName || `image-${Date.now()}.jpg`,
        });
      }
      const remainingNow = MAX_IMAGE_ATTACHMENTS - attachmentsRef.current.length;
      if (remainingNow <= 0 || valid.length === 0) {
        if (remainingNow <= 0) onToast(`最多添加 ${MAX_IMAGE_ATTACHMENTS} 张图片`);
        return;
      }
      const toAdd = valid.slice(0, remainingNow);
      setAttachments(prev => [...prev, ...toAdd].slice(0, MAX_IMAGE_ATTACHMENTS));
      const skipped = valid.length - toAdd.length;
      if (skipped > 0) {
        onToast(`已添加 ${toAdd.length} 张图片（已达 ${MAX_IMAGE_ATTACHMENTS} 张上限）`);
      } else {
        onToast(`已添加 ${toAdd.length} 张图片`);
      }
    } catch (err) {
      if (capturedEpoch !== epochRef.current) return;
      onError(err instanceof Error ? err.message : '选择图片失败');
    }
  }, [onError, onToast, originalImage]);

  const handlePickFile = useCallback(async () => {
    if (!sessionCwd) {
      onError('当前会话没有工作区目录，无法上传文件');
      return;
    }
    const capturedEpoch = epochRef.current;
    try {
      const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
      if (capturedEpoch !== epochRef.current) return;
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      if (typeof asset.size === 'number' && asset.size > MAX_UPLOAD_FILE_BYTES) {
        const mb = (asset.size / (1024 * 1024)).toFixed(1);
        onError(`文件过大（${mb} MB），单次上传上限为 8 MB`);
        return;
      }
      uploadAbortRef.current?.abort();
      const ac = new AbortController();
      uploadAbortRef.current = ac;
      setUploadingFile(true);

      const response = await fetch(asset.uri, { signal: ac.signal });
      if (capturedEpoch !== epochRef.current || ac.signal.aborted) return;
      const blob = await response.blob();
      if (blob.size > MAX_UPLOAD_FILE_BYTES) {
        const mb = (blob.size / (1024 * 1024)).toFixed(1);
        onError(`文件过大（${mb} MB），单次上传上限为 8 MB`);
        return;
      }
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        const onAbort = () => {
          reader.abort();
          reject(new Error('已取消上传'));
        };
        ac.signal.addEventListener('abort', onAbort, { once: true });
        reader.onloadend = () => {
          ac.signal.removeEventListener('abort', onAbort);
          const raw = typeof reader.result === 'string' ? reader.result : '';
          const idx = raw.indexOf(',');
          resolve(idx >= 0 ? raw.slice(idx + 1) : raw);
        };
        reader.onerror = () => {
          ac.signal.removeEventListener('abort', onAbort);
          reject(new Error('读取文件失败'));
        };
        reader.readAsDataURL(blob);
      });
      if (capturedEpoch !== epochRef.current || ac.signal.aborted) return;

      const uploaded = await client.uploadFile(
        {
          cwd: sessionCwd,
          name: asset.name || `file-${Date.now()}`,
          dataBase64: base64,
        },
        ac.signal,
      );
      if (capturedEpoch !== epochRef.current || ac.signal.aborted) return;
      onAppendFileRef(uploaded.relativePath);
      onToast(`已上传：${asset.name}`);
    } catch (err) {
      if (capturedEpoch !== epochRef.current) return;
      if (uploadAbortRef.current?.signal.aborted) return;
      onError(err instanceof Error ? err.message : '上传文件失败');
    } finally {
      if (capturedEpoch === epochRef.current) {
        setUploadingFile(false);
      }
    }
  }, [client, onAppendFileRef, onError, onToast, sessionCwd]);

  return {
    originalImage,
    setOriginalImage,
    attachments,
    uploadingFile,
    removeAttachment,
    clearAttachments,
    replaceAttachments,
    mergeAttachments,
    handleTakePhoto,
    handlePickMedia,
    handlePickFile,
  };
}
