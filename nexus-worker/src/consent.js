// The consent text the app shows before the first AI answer. The app stores the user's choice together with
// CONSENT_VERSION, and the server refuses AI requests that do not carry the current version.
// Change the wording => bump CONSENT_VERSION in wrangler.toml => everyone is asked again.
//
// Facts used (Cloudflare, "Workers AI: data usage", Aug 2026): Workers AI processes content only as long as needed
// to answer (zero data retention) and does not use it to train AI models. BioNexus's own cache is separate: it keeps
// answers to general questions for a few days, with no link to a person.

export const CONSENT_TEXT = {
  en: {
    title: 'Use online AI?',
    body:
      'To answer, your question is sent over the internet to an online AI service run by Cloudflare. So that the answer fits, the last few messages of this chat and, on a species page, that species\' name and short description may be sent too. Please do not write personal information such as your name, phone number or address.\n\nCloudflare states that it processes this content only as long as needed to answer and does not use it to train AI models. To save resources, BioNexus may keep the answers to general questions for a few days, not linked to you.\n\nAI can make mistakes, so check important facts. You can use BioNexus and Nexus without AI at any time, and you can turn AI off in Settings.',
    accept: 'Use AI',
    decline: 'Not now',
  },
  bn: {
    title: 'অনলাইন AI ব্যবহার করবে?',
    body:
      'উত্তর দিতে তোমার প্রশ্নটি ইন্টারনেটের মাধ্যমে Cloudflare-এর চালানো একটি অনলাইন AI সেবায় পাঠানো হবে। উত্তর যাতে প্রসঙ্গের সঙ্গে মেলে, এই চ্যাটের শেষ কয়েকটি বার্তা এবং তুমি কোনো প্রজাতির পেজে থাকলে সেই প্রজাতির নাম ও ছোট বিবরণও পাঠানো হতে পারে। নিজের নাম, ফোন নম্বর বা ঠিকানার মতো ব্যক্তিগত তথ্য লিখো না।\n\nCloudflare জানিয়েছে, তারা এই তথ্য শুধু উত্তর দিতে যতক্ষণ দরকার ততক্ষণ প্রক্রিয়া করে এবং AI মডেল প্রশিক্ষণে ব্যবহার করে না। সম্পদ বাঁচাতে BioNexus সাধারণ প্রশ্নের উত্তর কয়েক দিন জমিয়ে রাখতে পারে, যা তোমার সঙ্গে যুক্ত নয়।\n\nAI ভুল করতে পারে, তাই গুরুত্বপূর্ণ তথ্য মিলিয়ে নিও। AI ছাড়াই তুমি যখন খুশি BioNexus ও Nexus ব্যবহার করতে পারো, আর সেটিংস থেকে AI বন্ধ করা যায়।',
    accept: 'AI ব্যবহার করো',
    decline: 'এখন নয়',
  },
};

export const DISCLAIMER = {
  en: 'AI can make mistakes. Please verify important information.',
  bn: 'AI ভুল করতে পারে। গুরুত্বপূর্ণ তথ্য যাচাই করে নিও।',
};
