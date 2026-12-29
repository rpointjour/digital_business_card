import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Animated,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import Constants from 'expo-constants'
import * as Haptics from 'expo-haptics'
import * as Speech from 'expo-speech'
import { setAudioModeAsync } from 'expo-audio'
import { useEffect, useRef, useState } from 'react'
import { profile, projects, socialLinks } from '@rjp/shared'

const BG = '#08080a'
const ACCENT = '#c9960c'
const MUTED = 'rgba(255,255,255,0.45)'
const CARD_BG = 'rgba(255,255,255,0.05)'
const BORDER = 'rgba(255,255,255,0.08)'

type ChatMessage = { role: 'user' | 'assistant'; content: string }

// expo-speech exposes no gender field — match by name on iOS (Apple voices have
// human names) and by identifier/name pattern on Android (Google TTS uses codes).
const MALE_VOICE_NAMES_IOS = ['Aaron', 'Evan', 'Tom', 'Daniel', 'Arthur', 'Oliver', 'Nathan', 'Gordon', 'Ryan']
// Google TTS male voice codes: tpc/tpd/tph/iol are typically male;
// sfg (Standard Female Google) and tpf are female — avoid those.
const MALE_CODES_ANDROID = ['tpc', 'tpd', 'tph', 'iol', 'male', '#male']
const FEMALE_CODES_ANDROID = ['sfg', 'tpf', 'female']

async function pickMaleVoice(): Promise<string | undefined> {
  const voices = await Speech.getAvailableVoicesAsync()
  const english = voices.filter((v) => v.language.toLowerCase().startsWith('en'))

  if (Platform.OS === 'android') {
    const id = (v: Speech.Voice) => (v.identifier + ' ' + v.name).toLowerCase()
    const male = english.find((v) =>
      MALE_CODES_ANDROID.some((p) => id(v).includes(p)) &&
      !FEMALE_CODES_ANDROID.some((p) => id(v).includes(p))
    )
    // Fallback: last English voice — on Pixel devices female voices tend to be listed first
    return male?.identifier ?? english[english.length - 1]?.identifier
  }

  const byQuality = (quality: Speech.VoiceQuality) =>
    english.find((v) => v.quality === quality && MALE_VOICE_NAMES_IOS.some((name) => v.name.includes(name)))
  return byQuality(Speech.VoiceQuality.Enhanced)?.identifier ?? byQuality(Speech.VoiceQuality.Default)?.identifier
}

const SYSTEM_PROMPT = `You are a portfolio assistant for ${profile.name}, an Embedded & ML Engineer.
Answer visitor questions about his experience, skills, projects, and background.
Be concise, friendly, and helpful. Only answer questions relevant to ${profile.name.split(' ')[0]}'s portfolio.

Profile: ${JSON.stringify({
  name: profile.name,
  roles: profile.roles,
  bio: profile.bio,
  stats: profile.stats,
  email: profile.email,
})}

Projects: ${JSON.stringify(
  projects.map((p) => ({
    title: p.title,
    subtitle: p.subtitle,
    description: p.description,
    techStack: p.techStack,
  }))
)}

Social: ${JSON.stringify(socialLinks.map((s) => ({ name: s.name, url: s.url })))}`

const STARTER_PROMPTS = [
  'What projects have you worked on?',
  "What's your experience?",
  'How can I contact you?',
]

const CHAT_API_URL = Constants.expoConfig?.extra?.chatApiUrl as string | undefined

type OrbState = 'idle' | 'thinking' | 'speaking'

function ChatOrb({ state }: { state: OrbState }) {
  const pulse = useRef(new Animated.Value(1)).current
  const flicker = useRef(new Animated.Value(1)).current
  const ripple1 = useRef(new Animated.Value(0)).current
  const ripple2 = useRef(new Animated.Value(0)).current

  useEffect(() => {
    pulse.setValue(1)
    flicker.setValue(1)
    ripple1.setValue(0)
    ripple2.setValue(0)

    let loop: Animated.CompositeAnimation | null = null
    let staggerTimeout: ReturnType<typeof setTimeout> | null = null

    if (state === 'idle') {
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 1.05, duration: 1500, useNativeDriver: true }),
          Animated.timing(pulse, { toValue: 1, duration: 1500, useNativeDriver: true }),
        ])
      )
      loop.start()
    } else if (state === 'thinking') {
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(flicker, { toValue: 0.6, duration: 300, useNativeDriver: true }),
          Animated.timing(flicker, { toValue: 1, duration: 300, useNativeDriver: true }),
        ])
      )
      loop.start()
    } else {
      const ring1Loop = Animated.loop(Animated.timing(ripple1, { toValue: 1, duration: 1200, useNativeDriver: true }))
      const ring2Loop = Animated.loop(Animated.timing(ripple2, { toValue: 1, duration: 1200, useNativeDriver: true }))
      ring1Loop.start()
      staggerTimeout = setTimeout(() => ring2Loop.start(), 400)
      loop = { stop: () => { ring1Loop.stop(); ring2Loop.stop() } } as Animated.CompositeAnimation
    }

    return () => {
      loop?.stop()
      if (staggerTimeout) clearTimeout(staggerTimeout)
    }
  }, [state])

  const rippleStyle = (progress: Animated.Value) => ({
    opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] }),
    transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 1.8] }) }],
  })

  return (
    <View style={styles.orbWrap}>
      {state === 'speaking' && (
        <>
          <Animated.View style={[styles.orbRing, rippleStyle(ripple1)]} />
          <Animated.View style={[styles.orbRing, rippleStyle(ripple2)]} />
        </>
      )}
      <Animated.View
        style={[
          styles.orbOuter,
          state === 'idle' && { transform: [{ scale: pulse }] },
          state === 'thinking' && { opacity: flicker },
        ]}
      >
        <View style={styles.orbMid}>
          <View style={styles.orbCore} />
        </View>
      </Animated.View>
    </View>
  )
}

export default function ChatScreen() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [speakingIndex, setSpeakingIndex] = useState<number | null>(null)
  const listRef = useRef<FlatList>(null)
  const voiceRef = useRef<string | undefined>(undefined)
  const orbState: OrbState = speakingIndex !== null ? 'speaking' : loading ? 'thinking' : 'idle'

  useEffect(() => {
    setAudioModeAsync({ playsInSilentMode: true })
    pickMaleVoice().then((id) => { voiceRef.current = id })
    return () => { Speech.stop() }
  }, [])

  function toggleSpeak(index: number, content: string) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    Speech.stop()
    if (speakingIndex === index) {
      setSpeakingIndex(null)
      return
    }
    setSpeakingIndex(index)
    Speech.speak(content, {
      voice: voiceRef.current,
      pitch: Platform.OS === 'android' ? 0.8 : 1.0,
      onDone: () => setSpeakingIndex(null),
      onStopped: () => setSpeakingIndex(null),
      onError: () => setSpeakingIndex(null),
    })
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim()
    if (!trimmed || loading) return

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)

    const nextMessages: ChatMessage[] = [...messages, { role: 'user', content: trimmed }]
    setMessages(nextMessages)
    setInput('')
    setLoading(true)

    try {
      if (!CHAT_API_URL) throw new Error('Chat is not configured')

      const res = await fetch(CHAT_API_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ system: SYSTEM_PROMPT, messages: nextMessages }),
      })

      if (!res.ok) throw new Error(`Request failed (${res.status})`)

      const data = await res.json()
      const reply: string = data?.content?.[0]?.text ?? "Sorry, I didn't catch that."

      setMessages((prev) => [...prev, { role: 'assistant', content: reply }])
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: "Sorry, I couldn't reach the assistant right now. Try again in a bit." },
      ])
    } finally {
      setLoading(false)
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 100)
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={90}
      >
        <View style={styles.header}>
          <Text style={styles.sectionLabel}>03. Chat</Text>
          <View style={styles.headingRow}>
            <ChatOrb state={orbState} />
            <Text style={styles.heading}>ChatRJP</Text>
          </View>
        </View>

        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(_, i) => String(i)}
          contentContainerStyle={styles.messageList}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <Text style={styles.emptyText}>
                Ask me anything about {profile.name.split(' ')[0]}'s work, background, or projects.
              </Text>
              <View style={styles.chipsWrap}>
                {STARTER_PROMPTS.map((prompt) => (
                  <TouchableOpacity
                    key={prompt}
                    style={styles.chip}
                    onPress={() => sendMessage(prompt)}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.chipText}>{prompt}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          }
          renderItem={({ item, index }) => (
            <View
              style={[
                styles.bubble,
                item.role === 'user' ? styles.bubbleUser : styles.bubbleAssistant,
              ]}
            >
              <Text style={[styles.bubbleText, item.role === 'user' && styles.bubbleTextUser]}>
                {item.content}
              </Text>
              {item.role === 'assistant' && (
                <TouchableOpacity
                  style={styles.speakBtn}
                  onPress={() => toggleSpeak(index, item.content)}
                  activeOpacity={0.7}
                >
                  <Ionicons
                    name={speakingIndex === index ? 'volume-high' : 'volume-high-outline'}
                    size={15}
                    color={ACCENT}
                  />
                </TouchableOpacity>
              )}
            </View>
          )}
          ListFooterComponent={
            loading ? (
              <View style={[styles.bubble, styles.bubbleAssistant, styles.bubbleLoading]}>
                <ActivityIndicator size="small" color={ACCENT} />
              </View>
            ) : null
          }
        />

        <View style={styles.inputRow}>
          <TextInput
            style={styles.input}
            value={input}
            onChangeText={setInput}
            placeholder="Ask a question..."
            placeholderTextColor={MUTED}
            onSubmitEditing={() => sendMessage(input)}
            returnKeyType="send"
          />
          <TouchableOpacity
            style={styles.sendBtn}
            onPress={() => sendMessage(input)}
            activeOpacity={0.75}
            disabled={loading}
          >
            <Ionicons name="arrow-up" size={20} color={BG} />
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: BG },
  flex: { flex: 1 },
  header: { paddingHorizontal: 24, paddingTop: 24, paddingBottom: 12, maxWidth: 640, alignSelf: 'center', width: '100%' },
  sectionLabel: {
    fontSize: 12,
    color: ACCENT,
    letterSpacing: 4,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heading: { fontSize: 28, fontWeight: '700', color: '#ffffff' },
  orbWrap: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  orbOuter: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(201,150,12,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  orbMid: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(201,150,12,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  orbCore: { width: 14, height: 14, borderRadius: 7, backgroundColor: ACCENT },
  orbRing: {
    position: 'absolute',
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: ACCENT,
  },
  messageList: { paddingHorizontal: 24, paddingBottom: 16, maxWidth: 640, alignSelf: 'center', width: '100%', flexGrow: 1 },
  emptyState: { flex: 1, justifyContent: 'center', paddingTop: 40 },
  emptyText: { fontSize: 15, color: MUTED, lineHeight: 24, marginBottom: 20, textAlign: 'center' },
  chipsWrap: { gap: 10 },
  chip: {
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 16,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  chipText: { fontSize: 14, color: ACCENT, fontWeight: '500' },
  bubble: {
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 12,
    marginBottom: 10,
    maxWidth: '85%',
  },
  bubbleUser: {
    backgroundColor: ACCENT,
    alignSelf: 'flex-end',
  },
  bubbleAssistant: {
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: BORDER,
    alignSelf: 'flex-start',
  },
  bubbleLoading: { paddingVertical: 14, paddingHorizontal: 18 },
  bubbleText: { fontSize: 15, color: '#ffffff', lineHeight: 21 },
  bubbleTextUser: { color: BG, fontWeight: '500' },
  speakBtn: { alignSelf: 'flex-start', marginTop: 8 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 24,
    paddingVertical: 12,
    paddingBottom: 16,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    maxWidth: 640,
    alignSelf: 'center',
    width: '100%',
  },
  input: {
    flex: 1,
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 100,
    paddingHorizontal: 18,
    paddingVertical: 12,
    color: '#ffffff',
    fontSize: 15,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: ACCENT,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
