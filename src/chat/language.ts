// 0.35.2: reply in the language of the person's latest message. Souls and instructions are often written in
// English, and small models then drift into English even when the person wrote in Portuguese.

export const LANGUAGE_RULE = '\n\nLanguage: always reply in the same language as the latest message you are answering (Portuguese to Portuguese, Spanish to Spanish, and so on), even when these instructions, your soul or earlier messages are in another language. Keep the whole reply in that language, not a mix. Switch only when the user asks for another language, or a standing instruction names one.';
