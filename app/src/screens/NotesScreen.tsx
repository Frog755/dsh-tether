import React, { useMemo, useState } from 'react';
import {
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { NoteItem } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';

interface Props {
  theme: AppTheme;
  instanceId: string;
  notes: NoteItem[];
  onChange: (notes: NoteItem[]) => void;
  onBack: () => void;
}

function newId(): string {
  return `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function NotesScreen({ theme, instanceId, notes, onChange, onBack }: Props) {
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<{ id: string | null; title: string; body: string } | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!q) return sorted;
    return sorted.filter(n => `${n.title} ${n.body}`.toLowerCase().includes(q));
  }, [notes, query]);

  const openNew = () => setDraft({ id: null, title: '', body: '' });
  const openEdit = (note: NoteItem) => setDraft({ id: note.id, title: note.title, body: note.body });

  const saveDraft = () => {
    if (!draft) return;
    const now = Date.now();
    const title = draft.title.trim() || draft.body.trim().split('\n')[0].slice(0, 40) || '无标题';
    if (draft.id) {
      onChange(notes.map(n => (n.id === draft.id ? { ...n, title, body: draft.body, updatedAt: now } : n)));
    } else {
      onChange([
        { id: newId(), instanceId, title, body: draft.body, createdAt: now, updatedAt: now },
        ...notes,
      ]);
    }
    setDraft(null);
  };

  const deleteDraft = () => {
    if (draft?.id) onChange(notes.filter(n => n.id !== draft.id));
    setDraft(null);
  };

  if (draft) {
    return (
      <View style={[styles.container, { backgroundColor: theme.bg }]}>
        <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
          <TouchableOpacity onPress={() => setDraft(null)} style={{ paddingRight: 12 }}>
            <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>‹ 取消</Text>
          </TouchableOpacity>
          <Text style={[styles.title, { color: theme.text }]}>{draft.id ? '编辑笔记' : '新建笔记'}</Text>
          <View style={{ flex: 1 }} />
          <TouchableOpacity onPress={saveDraft}>
            <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '700' }}>保存</Text>
          </TouchableOpacity>
        </View>
        <TextInput
          style={[styles.titleInput, { color: theme.text, borderBottomColor: theme.divider }]}
          value={draft.title}
          onChangeText={title => setDraft({ ...draft, title })}
          placeholder="标题"
          placeholderTextColor={theme.textMuted}
        />
        <TextInput
          style={[styles.bodyInput, { color: theme.text }]}
          value={draft.body}
          onChangeText={body => setDraft({ ...draft, body })}
          placeholder="写点什么…"
          placeholderTextColor={theme.textMuted}
          multiline
          textAlignVertical="top"
          autoFocus={!draft.id}
        />
        {draft.id ? (
          <TouchableOpacity onPress={deleteDraft} style={[styles.deleteBtn, { backgroundColor: theme.dangerSoft }]}>
            <Text style={{ color: theme.danger, fontSize: 13, fontWeight: '700' }}>删除这条笔记</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
        <TouchableOpacity onPress={onBack} style={{ paddingRight: 12 }}>
          <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>笔记 ({notes.length})</Text>
        <View style={{ flex: 1 }} />
        <TouchableOpacity onPress={openNew}>
          <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '700' }}>＋ 新建</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.searchWrap}>
        <TextInput
          style={[styles.searchInput, { backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }]}
          value={query}
          onChangeText={setQuery}
          placeholder="搜索笔记…"
          placeholderTextColor={theme.textMuted}
        />
      </View>

      <FlatList
        data={filtered}
        keyExtractor={item => item.id}
        contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 32, gap: 10 }}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={{ color: theme.textMuted, fontSize: 14 }}>
              {notes.length ? '没有匹配的笔记' : '还没有笔记，点右上角新建一条。'}
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <TouchableOpacity onPress={() => openEdit(item)}>
              <Text style={{ color: theme.text, fontSize: 15, fontWeight: '700' }} numberOfLines={1}>
                {item.title}
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 4 }} numberOfLines={3}>
                {item.body || '（空）'}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 11, marginTop: 6 }}>
                {new Date(item.updatedAt).toLocaleString()}
              </Text>
            </TouchableOpacity>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 17, fontWeight: '700' },
  searchWrap: { paddingHorizontal: 14, paddingTop: 10 },
  searchInput: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14 },
  empty: { paddingVertical: 40, alignItems: 'center' },
  card: { borderWidth: 1, borderRadius: 12, padding: 12 },
  titleInput: { fontSize: 17, fontWeight: '700', paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  bodyInput: { flex: 1, fontSize: 15, lineHeight: 22, paddingHorizontal: 14, paddingVertical: 12 },
  deleteBtn: { margin: 14, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
});
