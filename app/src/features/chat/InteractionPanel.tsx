import React, { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { DshIcon } from '../../components/DshIcon.tsx';
import type { PendingInteraction } from '../../core/types.ts';
import type { AppTheme } from '../../theme.ts';
import type { InteractionCardState } from './types.ts';

interface InteractionPanelProps {
  theme: AppTheme;
  hostLabel: string;
  workspaceName?: string;
  interactions: PendingInteraction[];
  cardStates: Record<string, InteractionCardState>;
  selectedAnswers: Record<string, Record<string, string[]>>;
  customAnswers: Record<string, string>;
  onApprove: (interactionId: string, outcome: 'allowed-once' | 'rejected') => void;
  onToggleOption: (
    interactionId: string,
    questionId: string,
    label: string,
    multiSelect?: boolean,
  ) => void;
  onChangeCustomAnswer: (interactionId: string, questionId: string, value: string) => void;
  onSubmitQuestion: (
    interaction: PendingInteraction,
  ) => Promise<{ ok: boolean; firstUnansweredQuestionId?: string }>;
}

export const InteractionPanel = React.memo(function InteractionPanel({
  theme,
  hostLabel,
  workspaceName,
  interactions,
  cardStates,
  selectedAnswers,
  customAnswers,
  onApprove,
  onToggleOption,
  onChangeCustomAnswer,
  onSubmitQuestion,
}: InteractionPanelProps) {
  const scrollRef = useRef<ScrollView>(null);
  const questionYRef = useRef<Record<string, number>>({});
  const cardYRef = useRef<Record<string, number>>({});
  const [expandedDetails, setExpandedDetails] = useState<Record<string, boolean>>({});
  const [expandedCustomInputs, setExpandedCustomInputs] = useState<Record<string, boolean>>({});
  const [highlightedQuestionKey, setHighlightedQuestionKey] = useState<string | null>(null);

  const handleSubmit = useCallback(
    async (item: PendingInteraction) => {
      const res = await onSubmitQuestion(item);
      if (!res.ok && res.firstUnansweredQuestionId) {
        const key = `${item.interactionId}:${res.firstUnansweredQuestionId}`;
        setHighlightedQuestionKey(key);
        const cardY = cardYRef.current[item.interactionId] ?? 0;
        const qY = questionYRef.current[key] ?? 0;
        scrollRef.current?.scrollTo({ y: Math.max(0, cardY + qY - 12), animated: true });
      } else if (res.ok) {
        setHighlightedQuestionKey(null);
      }
    },
    [onSubmitQuestion],
  );

  if (interactions.length === 0) return null;

  const contextLine = workspaceName ? `${hostLabel} · ${workspaceName}` : hostLabel;

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scrollWrap}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      {interactions.map(item => {
        const cardState = cardStates[item.interactionId];
        const isSubmitting = cardState?.status === 'submitting';
        const isFailed = cardState?.status === 'failed';
        const detailsOpen = Boolean(expandedDetails[item.interactionId]);

        return (
          <View
            key={item.interactionId}
            onLayout={e => {
              cardYRef.current[item.interactionId] = e.nativeEvent.layout.y;
            }}
            style={[
              styles.card,
              {
                backgroundColor: theme.elevated,
                borderColor: isFailed ? theme.danger : theme.warning,
              },
            ]}
          >
            {item.kind === 'approval' ? (
              <>
                <View style={styles.headerRow}>
                  <View style={[styles.warnBadge, { backgroundColor: theme.warningSoft }]}>
                    <DshIcon name="ShieldCheck" size={16} color={theme.warning} />
                  </View>
                  <View style={styles.headerCopy}>
                    <Text style={[styles.cardTitle, { color: theme.text }]}>需要你的确认</Text>
                    <Text style={[styles.contextSub, { color: theme.textMuted }]} numberOfLines={1}>
                      {contextLine}
                    </Text>
                  </View>
                </View>

                <View style={[styles.toolSummaryBox, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}>
                  <Text style={[styles.toolName, { color: theme.text }]}>
                    {item.toolName || '工具调用'}
                  </Text>
                  {item.reason ? (
                    <Text
                      style={[styles.reasonText, { color: theme.textSecondary }]}
                      numberOfLines={detailsOpen ? undefined : 3}
                    >
                      {item.reason}
                    </Text>
                  ) : null}

                  {(item.reason && item.reason.length > 90) || item.callId ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={detailsOpen ? '收起完整详情' : '查看完整详情'}
                      accessibilityState={{ expanded: detailsOpen }}
                      onPress={() =>
                        setExpandedDetails(prev => ({
                          ...prev,
                          [item.interactionId]: !prev[item.interactionId],
                        }))
                      }
                      style={styles.detailToggle}
                    >
                      <Text style={[styles.detailToggleText, { color: theme.accent }]}>
                        {detailsOpen ? '收起详情' : '查看完整详情'}
                      </Text>
                      <DshIcon
                        name={detailsOpen ? 'ChevronUp' : 'ChevronRight'}
                        size={14}
                        color={theme.accent}
                      />
                    </Pressable>
                  ) : null}

                  {detailsOpen && item.callId ? (
                    <Text style={[styles.metaDetail, { color: theme.textMuted }]}>
                      调用 ID：{item.callId}
                    </Text>
                  ) : null}
                </View>

                {isFailed && cardState?.error ? (
                  <Text style={[styles.errorText, { color: theme.danger }]}>{cardState.error}</Text>
                ) : null}

                <View style={styles.approvalBtnRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="拒绝此操作"
                    accessibilityState={{
                      disabled: isSubmitting,
                      busy: isSubmitting && cardState?.submittingAction === 'rejected',
                    }}
                    disabled={isSubmitting}
                    onPress={() => onApprove(item.interactionId, 'rejected')}
                    style={({ pressed }) => [
                      styles.equalBtn,
                      {
                        backgroundColor: theme.dangerSoft,
                        borderColor: theme.danger,
                        borderWidth: 1,
                        opacity: isSubmitting ? 0.55 : pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    {isSubmitting && cardState?.submittingAction === 'rejected' ? (
                      <ActivityIndicator size="small" color={theme.danger} />
                    ) : (
                      <Text style={[styles.equalBtnText, { color: theme.danger }]}>拒绝</Text>
                    )}
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="允许执行一次"
                    accessibilityState={{
                      disabled: isSubmitting,
                      busy: isSubmitting && cardState?.submittingAction === 'allowed-once',
                    }}
                    disabled={isSubmitting}
                    onPress={() => onApprove(item.interactionId, 'allowed-once')}
                    style={({ pressed }) => [
                      styles.equalBtn,
                      {
                        backgroundColor: theme.success,
                        opacity: isSubmitting ? 0.55 : pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    {isSubmitting && cardState?.submittingAction === 'allowed-once' ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={[styles.equalBtnText, { color: '#FFFFFF' }]}>允许一次</Text>
                    )}
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <View style={styles.headerRow}>
                  <View style={[styles.warnBadge, { backgroundColor: theme.accentSoft }]}>
                    <DshIcon name="Chat" size={16} color={theme.accent} />
                  </View>
                  <View style={styles.headerCopy}>
                    <Text style={[styles.cardTitle, { color: theme.text }]}>需要你的回答</Text>
                    <Text style={[styles.contextSub, { color: theme.textMuted }]} numberOfLines={1}>
                      {contextLine}
                    </Text>
                  </View>
                </View>

                {(item.questions || []).map((q, qIdx, arr) => {
                  const picked = selectedAnswers[item.interactionId]?.[q.id] ?? [];
                  const qKey = `${item.interactionId}:${q.id}`;
                  const customVal = customAnswers[qKey] || '';
                  const showCustom = Boolean(expandedCustomInputs[qKey] || customVal.length > 0);
                  const isHighlighted = highlightedQuestionKey === qKey;

                  return (
                    <View
                      key={q.id}
                      onLayout={e => {
                        questionYRef.current[qKey] = e.nativeEvent.layout.y;
                      }}
                      style={[
                        styles.questionBlock,
                        isHighlighted && {
                          borderColor: theme.danger,
                          borderWidth: 1,
                          borderRadius: 12,
                          padding: 10,
                          backgroundColor: theme.dangerSoft,
                        },
                      ]}
                    >
                      <View style={styles.questionHeaderRow}>
                        {arr.length > 1 ? (
                          <View style={[styles.questionIndexPill, { backgroundColor: theme.surfaceAlt }]}>
                            <Text style={[styles.questionIndexText, { color: theme.textSecondary }]}>
                              第 {qIdx + 1}/{arr.length} 题
                            </Text>
                          </View>
                        ) : null}
                        <Text style={[styles.questionTypeHint, { color: theme.textMuted }]}>
                          {q.multiSelect ? '多选' : '单选'}
                        </Text>
                      </View>

                      <Text style={[styles.questionText, { color: theme.text }]}>{q.question}</Text>
                      {q.detail ? (
                        <Text style={[styles.questionDetail, { color: theme.textMuted }]}>
                          {q.detail}
                        </Text>
                      ) : null}

                      <View style={styles.optionList}>
                        {(q.options || []).map(opt => {
                          const isSelected = picked.includes(opt.label);
                          return (
                            <Pressable
                              key={opt.label}
                              accessibilityRole={q.multiSelect ? 'checkbox' : 'radio'}
                              accessibilityLabel={opt.label}
                              accessibilityState={{
                                checked: isSelected,
                                selected: isSelected,
                                disabled: isSubmitting,
                              }}
                              disabled={isSubmitting}
                              onPress={() => {
                                setHighlightedQuestionKey(null);
                                onToggleOption(item.interactionId, q.id, opt.label, q.multiSelect);
                              }}
                              style={({ pressed }) => [
                                styles.optionRowBtn,
                                {
                                  borderColor: isSelected ? theme.accent : theme.border,
                                  backgroundColor: isSelected ? theme.accentSoft : theme.surface,
                                  opacity: isSubmitting ? 0.6 : pressed ? 0.78 : 1,
                                },
                              ]}
                            >
                              <View
                                style={[
                                  q.multiSelect ? styles.checkboxVisual : styles.radioVisual,
                                  {
                                    borderColor: isSelected ? theme.accent : theme.textMuted,
                                    backgroundColor: isSelected ? theme.accent : 'transparent',
                                  },
                                ]}
                              >
                                {isSelected ? (
                                  q.multiSelect ? (
                                    <DshIcon name="Check" size={12} color={theme.accentText} />
                                  ) : (
                                    <View style={[styles.radioDot, { backgroundColor: theme.accentText }]} />
                                  )
                                ) : null}
                              </View>
                              <View style={styles.optionCopy}>
                                <Text
                                  style={[
                                    styles.optionLabel,
                                    {
                                      color: isSelected ? theme.accent : theme.text,
                                      fontWeight: isSelected ? '600' : '400',
                                    },
                                  ]}
                                >
                                  {opt.label}
                                </Text>
                                {opt.description ? (
                                  <Text style={[styles.optionDesc, { color: theme.textMuted }]}>
                                    {opt.description}
                                  </Text>
                                ) : null}
                              </View>
                            </Pressable>
                          );
                        })}
                      </View>

                      {showCustom ? (
                        <TextInput
                          accessibilityLabel={`第 ${qIdx + 1} 题自定义回答`}
                          editable={!isSubmitting}
                          style={[
                            styles.customInput,
                            {
                              borderColor: theme.border,
                              color: theme.text,
                              backgroundColor: theme.bg,
                            },
                          ]}
                          value={customVal}
                          onChangeText={val => {
                            setHighlightedQuestionKey(null);
                            onChangeCustomAnswer(item.interactionId, q.id, val);
                          }}
                          placeholder="输入自定义回答..."
                          placeholderTextColor={theme.placeholder}
                        />
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="输入自定义回答"
                          disabled={isSubmitting}
                          onPress={() =>
                            setExpandedCustomInputs(prev => ({ ...prev, [qKey]: true }))
                          }
                          style={styles.expandCustomBtn}
                        >
                          <DshIcon name="Edit" size={14} color={theme.accent} />
                          <Text style={[styles.expandCustomText, { color: theme.accent }]}>
                            输入自定义回答
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  );
                })}

                {isFailed && cardState?.error ? (
                  <Text style={[styles.errorText, { color: theme.danger }]}>{cardState.error}</Text>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="提交回答"
                  accessibilityState={{ disabled: isSubmitting, busy: isSubmitting }}
                  disabled={isSubmitting}
                  onPress={() => void handleSubmit(item)}
                  style={({ pressed }) => [
                    styles.submitQuestionBtn,
                    {
                      backgroundColor: theme.accent,
                      opacity: isSubmitting ? 0.6 : pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  {isSubmitting ? (
                    <ActivityIndicator size="small" color={theme.accentText} />
                  ) : (
                    <Text style={[styles.equalBtnText, { color: theme.accentText }]}>
                      {isFailed ? '重试提交' : '提交回答'}
                    </Text>
                  )}
                </Pressable>
              </>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  scrollWrap: {
    flexGrow: 0,
    maxHeight: 340,
  },
  scrollContent: {
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 4,
    gap: 10,
  },
  card: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  warnBadge: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCopy: {
    flex: 1,
  },
  cardTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
  },
  contextSub: {
    fontSize: 12,
    lineHeight: 17,
    marginTop: 1,
  },
  toolSummaryBox: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  toolName: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
  reasonText: {
    fontSize: 14,
    lineHeight: 21,
  },
  detailToggle: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
  },
  detailToggleText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  metaDetail: {
    fontSize: 12,
    lineHeight: 17,
  },
  errorText: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '500',
  },
  approvalBtnRow: {
    flexDirection: 'row',
    gap: 12,
  },
  equalBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  equalBtnText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '600',
  },
  questionBlock: {
    gap: 8,
  },
  questionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  questionIndexPill: {
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  questionIndexText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },
  questionTypeHint: {
    fontSize: 12,
    lineHeight: 17,
  },
  questionText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '600',
  },
  questionDetail: {
    fontSize: 13,
    lineHeight: 19,
  },
  optionList: {
    gap: 8,
  },
  optionRowBtn: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  radioVisual: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  checkboxVisual: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionCopy: {
    flex: 1,
  },
  optionLabel: {
    fontSize: 14,
    lineHeight: 20,
  },
  optionDesc: {
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  expandCustomBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
  },
  expandCustomText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  customInput: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    lineHeight: 20,
  },
  submitQuestionBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
