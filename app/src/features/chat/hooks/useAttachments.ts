import { useCallback, useEffect, useRef, useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import type { DshBridgeClient } from '../../../core/client.ts';
import {
  MAX_IMAGE_ATTACHMENTS,
  getUploadFileMaxBytes,
  mergeImageAttachmentsWithBudget,
  planAtomicAttachmentMerge,
  prepareImageAttachment,
  totalAttachmentsBase64Bytes,
} from '../../../core/imageAttachment.ts';
import type { ImageAttachment } from '../../../core/types.ts';

export { MAX_IMAGE_ATTACHMENTS };

function formatImageRejectReason(
  reason: 'empty' | 'unsupported-format' | 'too-large',
  originalImage: boolean,
  isRemote: boolean,
): string {
  if (reason === 'unsupported-format') {
    return originalImage
      ? '不支持的图片格式，请切换为“压缩”模式或选择 JPG/PNG/WebP/GIF 图片'
      : '不支持的图片格式，请选择 JPG/PNG/WebP/GIF 图片';
  }
  if (reason === 'too-large') {
    if (isRemote) {
      return originalImage
        ? '当前通过 DSH Remote 连接，图片总大小超过单次发送上限（约 2.8 MB），请切换“压缩”模式或减少图片数量'
        : '当前通过 DSH Remote 连接，图片总大小超过单次发送上限（约 2.8 MB），请减少图片数量';
    }
    return originalImage
      ? '图片总大小超过单次发送上限（约 8 MB），请切换“压缩”模式或减少图片数量'
      : '图片总大小超过单次发送上限（约 8 MB），请减少图片数量';
  }
  return '读取图片数据失败';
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

  const mergeAttachments = useCallback(
    (incoming: ImageAttachment[]): boolean => {
      const isRemote = client.isRemoteTransport();
      const result = mergeImageAttachmentsWithBudget(attachmentsRef.current, incoming, { isRemote });
      if (result.addedCount > 0) {
        setAttachments(result.merged);
      }
      if (result.skippedSizeLimit > 0) {
        onError(
          `部分图片未合并（${result.skippedSizeLimit} 张）：${formatImageRejectReason('too-large', originalImage, isRemote)}`,
        );
        return false;
      }
      if (result.skippedCountLimit > 0) {
        onToast(`最多添加 ${MAX_IMAGE_ATTACHMENTS} 张图片，已跳过超出数量的图片`);
        return false;
      }
      return true;
    },
    [client, onError, onToast, originalImage],
  );

  const tryMergeAttachmentsAtomic = useCallback(
    (incoming: ImageAttachment[]): boolean => {
      const isRemote = client.isRemoteTransport();
      const plan = planAtomicAttachmentMerge(attachmentsRef.current, incoming, { isRemote });
      if (!plan.ok) {
        if (plan.reason === 'size-limit') {
          const limitLabel = isRemote ? '约 2.8 MB（DSH Remote 上限）' : '约 8 MB';
          onError(
            `无法合并失败消息中的图片：合并后超过当前连接单次上限（${limitLabel}），已保留原失败消息（可先移除草稿图片或选择覆盖）`,
          );
        } else {
          onError(
            `无法合并失败消息中的图片：合并后超过最多 ${MAX_IMAGE_ATTACHMENTS} 张上限，已保留原失败消息（可先移除草稿图片或选择覆盖）`,
          );
        }
        return false;
      }
      setAttachments(plan.merged);
      return true;
    },
    [client, onError],
  );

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
      if (attachmentsRef.current.length >= MAX_IMAGE_ATTACHMENTS) {
        onToast(`最多添加 ${MAX_IMAGE_ATTACHMENTS} 张图片`);
        return;
      }
      const isRemote = client.isRemoteTransport();
      const prepared = prepareImageAttachment(asset, {
        existingBase64Bytes: totalAttachmentsBase64Bytes(attachmentsRef.current),
        fallbackPrefix: 'photo',
        isRemote,
      });
      if (!prepared.ok) {
        onError(
          prepared.reason === 'empty'
            ? '读取照片数据失败'
            : formatImageRejectReason(prepared.reason, originalImage, isRemote),
        );
        return;
      }
      const nextImg = prepared.attachment;
      setAttachments(prev => (prev.length >= MAX_IMAGE_ATTACHMENTS ? prev : [...prev, nextImg]));
      onToast('已添加 1 张照片');
    } catch (err) {
      if (capturedEpoch !== epochRef.current) return;
      onError(err instanceof Error ? err.message : '拍照失败');
    }
  }, [client, onError, onToast, originalImage]);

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
      const remainingNow = MAX_IMAGE_ATTACHMENTS - attachmentsRef.current.length;
      if (remainingNow <= 0) {
        onToast(`最多添加 ${MAX_IMAGE_ATTACHMENTS} 张图片`);
        return;
      }
      const isRemote = client.isRemoteTransport();
      const valid: ImageAttachment[] = [];
      let runningBytes = totalAttachmentsBase64Bytes(attachmentsRef.current);
      let firstReject: 'empty' | 'unsupported-format' | 'too-large' | null = null;
      let rejectedCount = 0;
      let overflowCount = 0;

      for (const asset of res.assets) {
        if (valid.length >= remainingNow) {
          overflowCount += 1;
          continue;
        }
        const prepared = prepareImageAttachment(asset, {
          existingBase64Bytes: runningBytes,
          fallbackPrefix: 'image',
          isRemote,
        });
        if (!prepared.ok) {
          rejectedCount += 1;
          if (!firstReject) firstReject = prepared.reason;
          continue;
        }
        valid.push(prepared.attachment);
        runningBytes += prepared.attachment.data.length;
      }

      if (valid.length === 0) {
        if (firstReject) {
          onError(formatImageRejectReason(firstReject, originalImage, isRemote));
        }
        return;
      }

      setAttachments(prev => [...prev, ...valid].slice(0, MAX_IMAGE_ATTACHMENTS));
      if (rejectedCount > 0 && firstReject) {
        onError(
          `已添加 ${valid.length} 张图片，另有 ${rejectedCount} 张未添加：${formatImageRejectReason(firstReject, originalImage, isRemote)}`,
        );
      } else if (overflowCount > 0) {
        onToast(`已添加 ${valid.length} 张图片（已达 ${MAX_IMAGE_ATTACHMENTS} 张上限）`);
      } else {
        onToast(`已添加 ${valid.length} 张图片`);
      }
    } catch (err) {
      if (capturedEpoch !== epochRef.current) return;
      onError(err instanceof Error ? err.message : '选择图片失败');
    }
  }, [client, onError, onToast, originalImage]);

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
      const isRemote = client.isRemoteTransport();
      const maxUploadBytes = getUploadFileMaxBytes(isRemote);
      const maxMbLabel = isRemote ? '2.8 MB（DSH Remote 上限）' : '8 MB';
      if (typeof asset.size === 'number' && asset.size > maxUploadBytes) {
        const mb = (asset.size / (1024 * 1024)).toFixed(1);
        onError(`文件过大（${mb} MB），当前连接单次上传上限为 ${maxMbLabel}`);
        return;
      }
      uploadAbortRef.current?.abort();
      const ac = new AbortController();
      uploadAbortRef.current = ac;
      setUploadingFile(true);

      const response = await fetch(asset.uri, { signal: ac.signal });
      if (capturedEpoch !== epochRef.current || ac.signal.aborted) return;
      const blob = await response.blob();
      if (blob.size > maxUploadBytes) {
        const mb = (blob.size / (1024 * 1024)).toFixed(1);
        onError(`文件过大（${mb} MB），当前连接单次上传上限为 ${maxMbLabel}`);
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
    tryMergeAttachmentsAtomic,
    handleTakePhoto,
    handlePickMedia,
    handlePickFile,
  };
}
