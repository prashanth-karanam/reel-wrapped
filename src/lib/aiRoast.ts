import type { FriendDossier } from '../types/reel';
import { formatNum } from './telemetry';

export type AiAnalysisStyle = 'roast' | 'diagnosis' | 'wholesome';

export function buildGeminiPrompt(
  friend: FriendDossier,
  viewerName: string = 'You',
  style: AiAnalysisStyle = 'roast'
): string {
  const topCreator = friend.creators[0]?.handle || 'random creators';
  const topReaction = friend.reactions[0]?.emoji || '🔥';
  const topTag = friend.hashtags[0]?.tag || '#reels';
  const friendFirstName = friend.name.split(' ')[0];

  const context = `
TELEMETRY DATA FOR INSTAGRAM DM REEL EXCHANGE:
- Friend Name: ${friend.name} (${friend.handle})
- Viewer/User: ${viewerName}
- Total Reels Exchanged: ${formatNum(friend.totalReels)}
- ${friendFirstName}'s Share: ${friend.friendRatio}% (${formatNum(friend.friendCount)} reels)
- ${viewerName}'s Share: ${friend.youRatio}% (${formatNum(friend.youCount)} reels)
- Active Streak: ${friend.activeStreak} days (Best: ${friend.bestStreak} days)
- Late-Night Score (11 PM - 4 AM): ${friend.nightScore}%
- Median Reply Reflex: ${friend.responseReflex || 'Variable'}
- Primary Archetype Tag: "${friend.primaryRole}"
- Top Shared Creator: ${topCreator}
- Top Hashtag: ${topTag}
- Top Reaction Emoji: ${topReaction}
`;

  if (style === 'diagnosis') {
    return `You are a satirical clinical psychologist specializing in internet culture and social media addictions.
${context}
Task: Write a hilarious, clinical "Brainrot & Dopamine Diagnosis" in 2 to 3 sentences.
Include:
1. An official-sounding psychiatric disorder name (e.g. "Stage 4 Asymmetrical Dopamine Dependency", "Chronic Nocturnal Doomscroll Syndrome").
2. A description of their specific symptoms referencing their night score (${friend.nightScore}%) or send ratio (${friend.friendRatio}% vs ${friend.youRatio}%).
3. A comedic prescription or recommended lifestyle change.
Rules: Maximum 3 sentences. Punchy, witty, no markdown bullet points or headers. Plain text only.`;
  }

  if (style === 'wholesome') {
    return `You are a warm, witty friend who loves celebrating close bonds.
${context}
Task: Write a sweet, affectionate, and lightly humorous 2-to-3 sentence tribute celebrating this friendship.
Reference their shared humor, loyalty, streaks (${friend.bestStreak} days), or late-night connection.
Rules: Maximum 3 sentences. Warm and memorable. No bullet points or headers. Plain text only.`;
  }

  // Default: 'roast'
  return `You are a sharp, hilarious, culturally tapped-in pop-culture commentator and meme connoisseur.
${context}
Task: Write a savage, hilarious, playful 2-to-3 sentence roast of their Instagram Reel dynamic.
Call out whoever sends way more reels (${friend.friendRatio > friend.youRatio ? friendFirstName : viewerName}), their late-night insomnia loop (${friend.nightScore}% night owl), their reliance on ${topCreator}, or their ${topReaction} spam.
Rules: Maximum 3 sentences. Highly witty, culturally literate, playful and affectionate (not mean-spirited). No bullet points, no markdown headers. Plain text only.`;
}

export function generateLocalAiRoast(
  friend: FriendDossier,
  viewerName: string = 'You',
  style: AiAnalysisStyle = 'roast'
): string {
  const friendFirstName = friend.name.split(' ')[0];
  const topCreator = friend.creators[0]?.handle || '@creators';
  const topEmoji = friend.reactions[0]?.emoji || '💀';
  const topTag = friend.hashtags[0]?.tag || '#reels';

  if (style === 'diagnosis') {
    if (friend.nightScore >= 40) {
      return `Diagnosis: Acute Circadian Desynchronization with Vampire-Tier Reel Fixation. Symptoms include exchanging ${formatNum(friend.totalReels)} clips primarily under moonlight while blue-light destroys melatonin production. Prescription: 200mg of sunlight and a screen curfew before the algorithm claims their soul.`;
    }
    if (friend.friendRatio >= 65) {
      return `Diagnosis: Severe Asymmetric Content Pipeline Syndrome (${friend.friendRatio}% emitter volume). Subject ${friendFirstName} displays uncontrollable reel forwarding reflexes while ${viewerName} provides passive visual consumption. Prescription: Mandate immediate 1:1 send parity or formalize a curator employment contract.`;
    }
    return `Diagnosis: Chronic Shared Brainrot Disorder (Grade III). Both subjects demonstrate near-identical dopamine resonance, sustained over a ${friend.bestStreak}-day peak streak with compulsive ${topEmoji} reactions. Prescription: Continue daily dosage; patient prognosis is irreversibly online.`;
  }

  if (style === 'wholesome') {
    if (friend.bestStreak >= 14) {
      return `A ${friend.bestStreak}-day peak reel streak isn't just an algorithm metric — it's a daily rhythm of thinking of each other across ${formatNum(friend.totalReels)} shared moments. Whether it's 2 AM laughs or quick midday checks, you two have built a genuinely unbreakable digital wavelength.`;
    }
    return `Across ${formatNum(friend.totalReels)} reels and countless shared laughs, your inbox with ${friendFirstName} is proof that the best friendships speak their own dialect of ${topTag} and ${topEmoji}. That kind of effortless banter is rare — keep forwarding the good stuff.`;
  }

  // Roast style
  if (friend.friendRatio >= 68) {
    return `${friendFirstName} isn't your friend; they're your unpaid full-time social media algorithm broadcasting ${friend.friendRatio}% of every reel in this chat. At this point, you should send them a 1099 tax form for curating your entire cultural worldview while you just tap ${topEmoji}.`;
  }

  if (friend.youRatio >= 65) {
    return `You're bombarding ${friendFirstName} with ${formatNum(friend.youCount)} reels (${friend.youRatio}% of the chat) while they casually leave you on delivered for 48 hours. Please respect yourself, put the phone face down, and let the poor person breathe.`;
  }

  if (friend.nightScore >= 45) {
    return `With a ${friend.nightScore}% night-owl rating between 11 PM and 4 AM, this chat is less of a friendship and more of an insomnia support group sponsored by ${topCreator}. Normal people sleep at 3 AM; you two trade brainrot and convince yourselves you'll wake up early tomorrow.`;
  }

  if (friend.streak >= 25) {
    return `A ${friend.streak}-day active reel streak represents more commitment than most modern marriages. If Instagram servers ever go down, the withdrawal symptoms from not forwarding ${topTag} memes might trigger a medical emergency.`;
  }

  return `A remarkably balanced ${friend.friendRatio}/${friend.youRatio} send ratio across ${formatNum(friend.totalReels)} reels proves you two share a single collective braincell. You're both trapped in the exact same dopamine spiral, and neither of you has any intention of escaping.`;
}
