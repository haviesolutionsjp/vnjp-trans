import React, { useState, useEffect, useRef } from "react";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { Mic, MicOff, ArrowRightLeft, Volume2, VolumeX, History, Settings, ChevronRight, RotateCcw } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";

// Initialize Gemini
const AI_MODEL = "gemini-3.1-flash-lite"; // Ultra low latency model for basic tasks

type Language = "vi" | "ja";

interface Message {
  id: string;
  original: string;
  translated: string;
  from: Language;
  to: Language;
  timestamp: Date;
}

const App: React.FC = () => {
  const [isListening, setIsListening] = useState(false);
  const [sourceLang, setSourceLang] = useState<Language>("vi");
  const [targetLang, setTargetLang] = useState<Language>("ja");
  const [interimText, setInterimText] = useState("");
  const [finalText, setFinalText] = useState("");
  const [translatedText, setTranslatedText] = useState("");
  const [isTranslating, setIsTranslating] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [history, setHistory] = useState<Message[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [isSupported, setIsSupported] = useState(true);

  const recognitionRef = useRef<any>(null);
  const synthRef = useRef<SpeechSynthesis | null>(window.speechSynthesis);
  const aiRef = useRef<any>(null);
  const wsRef = useRef<WebSocket | null>(null);

  // Initialize WebSocket
  useEffect(() => {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}`);
    
    ws.onopen = () => console.log("Connected to backend sync");
    ws.onerror = (err) => console.error("WS error", err);
    wsRef.current = ws;

    return () => ws.close();
  }, []);

  // Initialize AI
  useEffect(() => {
    if (process.env.GEMINI_API_KEY) {
      aiRef.current = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    }
  }, []);

  const isListeningRef = useRef(false);

  // Sync ref with state
  useEffect(() => {
    isListeningRef.current = isListening;
  }, [isListening]);

  // Initialize Speech Recognition
  useEffect(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (SpeechRecognition) {
      setIsSupported(true);
      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = sourceLang === "vi" ? "vi-VN" : "ja-JP";

      recognition.onstart = () => {
        console.log("Recognition started");
        setIsListening(true);
      };

      recognition.onresult = (event: any) => {
        let interimTranscript = "";
        let finalTranscript = "";

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          if (event.results[i].isFinal) {
            finalTranscript += event.results[i][0].transcript;
          } else {
            interimTranscript += event.results[i][0].transcript;
          }
        }

        if (finalTranscript) {
          const textToTranslate = finalTranscript.trim();
          if (textToTranslate) {
            setFinalText(textToTranslate);
            setInterimText("");
            translateText(textToTranslate, true);
          }
        } else if (interimTranscript.trim().length > 8) {
          // Trigger translation for shorter interim segments to feel "instant"
          setInterimText(interimTranscript);
          debounceTranslate(interimTranscript);
        } else {
          setInterimText(interimTranscript);
        }
      };

      recognition.onerror = (event: any) => {
        console.error("Speech recognition error", event.error);
        if (event.error !== "no-speech" && event.error !== "aborted") {
          setIsListening(false);
        }
      };

      recognition.onend = () => {
        if (isListeningRef.current && recognitionRef.current === recognition) {
          try {
            recognition.start();
          } catch (e) {
            console.error("Failed to restart recognition", e);
          }
        }
      };

      recognitionRef.current = recognition;

      return () => {
        recognition.onend = null;
        try {
          recognition.stop();
        } catch (e) {}
      };
    } else {
      setIsSupported(false);
    }
  }, [sourceLang]);

  const lastTranslatedRef = useRef("");
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  const debounceTranslate = (text: string) => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      // Very aggressive interim translation: trigger if 3+ chars or 1 phrase added
      if (text.trim() !== lastTranslatedRef.current.trim() && (text.length > lastTranslatedRef.current.length + 3)) {
        translateText(text, false);
      }
    }, 100); // 100ms for near-instant feel
  };

  const translateText = async (text: string, isFinal: boolean) => {
    if (!text || !aiRef.current || text.trim() === lastTranslatedRef.current.trim()) return;

    // Aggressive translation: allow interim translations even for short strings
    lastTranslatedRef.current = text;
    if (isFinal) setIsTranslating(true);

    try {
      const targetName = targetLang === 'vi' ? 'Vietnamese' : 'Japanese';
      // Use a very concise prompt for maximum speed
      const prompt = `Translate to ${targetName}: "${text}" (JSON: false, text_only: true)`;

      const response = await aiRef.current.models.generateContent({ 
        model: AI_MODEL,
        contents: prompt,
        config: {
          temperature: 0,
          // Removed thinkingConfig as it might add latency for such simple tasks
        }
      });

      const translated = response.text?.trim() || "";
      
      if (translated && translated !== translatedText) {
        setTranslatedText(translated);
        
        if (isFinal) {
          const newMessage: Message = {
            id: Math.random().toString(36).substr(2, 9),
            original: text,
            translated: translated,
            from: sourceLang,
            to: targetLang,
            timestamp: new Date()
          };
          
          setHistory(prev => [newMessage, ...prev].slice(0, 20));

          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: "log", data: newMessage }));
          }

          if (autoSpeak) {
            // Instant play after final result
            speakText(translated, targetLang);
          }
        }
      }
    } catch (error) {
      console.error("Translation error", error);
    } finally {
      if (isFinal) setIsTranslating(false);
    }
  };

  const speakText = (text: string, lang: Language) => {
    if (!synthRef.current) return;
    synthRef.current.cancel(); // Stop current speech
    
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang === "vi" ? "vi-VN" : "ja-JP";
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    synthRef.current.speak(utterance);
  };

  const toggleListening = () => {
    if (!isSupported) {
      alert("Speech Recognition is not supported in this browser. Please use Chrome or Safari.");
      return;
    }

    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch (e) {}
      setIsListening(false);
    } else {
      setFinalText("");
      setTranslatedText("");
      setInterimText("");
      try {
        recognitionRef.current?.start();
        setIsListening(true);
      } catch (e) {
        console.error("Failed to start recognition", e);
        // Sometimes it stays in a pending state, try to stop and restart
        try {
          recognitionRef.current?.stop();
          setTimeout(() => {
            recognitionRef.current?.start();
            setIsListening(true);
          }, 100);
        } catch (err) {
          setIsListening(false);
        }
      }
    }
  };

  const switchLanguages = () => {
    // Stop listening before switching to ensure clean state
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
    const newSource = targetLang;
    const newTarget = sourceLang;
    setSourceLang(newSource);
    setTargetLang(newTarget);
    setFinalText("");
    setTranslatedText("");
    setInterimText("");
  };

  return (
    <div className="min-h-screen bg-[#050505] text-[#FFFFFF] font-sans selection:bg-orange-500/30 overflow-hidden flex flex-col items-center justify-center p-0 md:p-8">
      {/* Branding Element - Only visible on wide screens */}
      <div className="fixed bottom-10 right-10 flex flex-col items-end opacity-5 pointer-events-none hidden lg:flex">
        <div className="text-8xl font-black text-[#FFFFFF] tracking-tighter">REALTIME</div>
        <div className="text-2xl font-light text-[#FFFFFF] tracking-[0.5em] mt-[-20px]">TRANSLATOR</div>
      </div>

      {/* Mobile-style Container */}
      <div className="w-full h-full md:w-[400px] md:h-[800px] md:max-h-[90vh] bg-[#0A0A0A] md:rounded-[48px] md:border md:border-[#222] md:shadow-2xl flex flex-col relative overflow-hidden transition-all duration-500">
        
        {/* Status Bar / Header */}
        <header className="pt-12 px-8 flex justify-between items-center z-10">
          <div className="flex items-center gap-2">
            <div className={`w-2 h-2 rounded-full ${isListening ? 'bg-orange-500 animate-pulse' : 'bg-[#444]'}`} />
            <span className="text-[10px] uppercase tracking-[0.2em] font-semibold text-[#666]">
              {isListening ? 'Realtime / Low Latency' : 'Standby / Ready'}
            </span>
          </div>
          <div className="flex gap-2">
            <button 
              onClick={() => setShowHistory(!showHistory)}
              className="w-8 h-8 rounded-full border border-[#222] flex items-center justify-center hover:bg-white/5 transition-colors"
            >
              <History size={14} className="text-[#666]" />
            </button>
            <button 
              onClick={() => setAutoSpeak(!autoSpeak)}
              className="w-8 h-8 rounded-full border border-[#222] flex items-center justify-center hover:bg-white/5 transition-colors"
            >
              {autoSpeak ? <Volume2 size={14} className="text-orange-500" /> : <VolumeX size={14} className="text-[#666]" />}
            </button>
          </div>
        </header>

        {/* Language Switcher */}
        <div className="mt-8 px-8 flex items-center justify-between z-10">
          <button 
            onClick={() => sourceLang === 'ja' && switchLanguages()}
            className="flex flex-col items-start text-left hover:opacity-70 transition-opacity"
          >
            <span className="text-[11px] text-[#444] uppercase tracking-wider mb-1">From</span>
            <span className={`text-xl font-medium tracking-tight ${sourceLang === 'vi' ? 'text-white' : 'text-[#666]'}`}>
              {sourceLang === 'vi' ? 'Tiếng Việt' : '日本語'}
            </span>
          </button>
          <button 
            onClick={switchLanguages}
            className="w-12 h-12 rounded-full border border-[#222] flex items-center justify-center bg-[#111] hover:bg-[#151515] transition-all active:rotate-180 duration-500"
          >
            <ArrowRightLeft size={20} className="text-orange-500" />
          </button>
          <button 
            onClick={() => sourceLang === 'vi' && switchLanguages()}
            className="flex flex-col items-end text-right hover:opacity-70 transition-opacity"
          >
            <span className="text-[11px] text-[#444] uppercase tracking-wider mb-1">To</span>
            <span className={`text-xl font-medium tracking-tight ${targetLang === 'vi' ? 'text-white' : 'text-[#666]'}`}>
              {targetLang === 'vi' ? 'Tiếng Việt' : '日本語'}
            </span>
          </button>
        </div>

        {/* Main Display Area */}
        <main className="flex-1 px-8 pt-10 flex flex-col justify-start z-10 overflow-hidden relative">
          <AnimatePresence mode="wait">
            {!showHistory ? (
              <motion.div 
                key="main"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="flex-1 flex flex-col space-y-10"
              >
                {/* Source Text */}
                <div className="opacity-40 transition-opacity duration-700">
                  <p className="text-[32px] leading-[1.1] font-light tracking-tight break-words">
                    {finalText || interimText || (
                      <span className="opacity-20 italic text-xl">Start speaking...</span>
                    )}
                    {interimText && <span className="opacity-60"> {interimText}</span>}
                  </p>
                </div>

                {/* Translated Text */}
                <div className="relative min-h-[140px]">
                  {isTranslating ? (
                    <div className="flex gap-1 py-4">
                      <motion.div animate={{ height: [8, 24, 8] }} transition={{ repeat: Infinity, duration: 0.6 }} className="w-1 bg-orange-500/50 rounded-full" />
                      <motion.div animate={{ height: [12, 16, 12] }} transition={{ repeat: Infinity, duration: 0.6, delay: 0.1 }} className="w-1 bg-orange-500/50 rounded-full" />
                      <motion.div animate={{ height: [8, 20, 8] }} transition={{ repeat: Infinity, duration: 0.6, delay: 0.2 }} className="w-1 bg-orange-500/50 rounded-full" />
                    </div>
                  ) : (
                    <motion.div
                      initial={{ y: 20, opacity: 0 }}
                      animate={{ y: 0, opacity: 1 }}
                      transition={{ type: "spring", damping: 20 }}
                    >
                      <p className="text-[40px] leading-[1.05] font-medium tracking-tight text-white break-words">
                        {translatedText}
                      </p>
                      {translatedText && autoSpeak && (
                        <div className="mt-4 flex gap-1 items-center">
                          <div className="w-1 h-3 bg-orange-500 rounded-full animate-bounce" />
                          <div className="w-1 h-5 bg-orange-500 rounded-full animate-bounce [animation-delay:0.1s]" />
                          <div className="w-1 h-2 bg-orange-500 rounded-full animate-bounce [animation-delay:0.2s]" />
                          <span className="text-[10px] text-orange-500 uppercase tracking-widest ml-2 font-bold select-none">Auto Play</span>
                        </div>
                      )}
                    </motion.div>
                  )}
                </div>
              </motion.div>
            ) : (
              /* History Pane */
              <motion.div 
                key="history"
                initial={{ x: 20, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: 20, opacity: 0 }}
                className="flex-1 flex flex-col gap-4 overflow-y-auto no-scrollbar pb-10"
              >
                <div className="flex items-center justify-between pb-4 border-b border-[#222]">
                  <h2 className="text-[11px] text-[#666] uppercase tracking-[0.2em] font-bold">Encounters</h2>
                  <button onClick={() => setHistory([])} className="text-[10px] text-orange-500/50 uppercase font-bold hover:text-orange-500">Reset</button>
                </div>
                {history.map((msg) => (
                  <div key={msg.id} className="group cursor-pointer">
                    <p className="text-xs text-[#444] mb-1">{msg.original}</p>
                    <p className="text-lg font-medium text-white group-hover:text-orange-500 transition-colors">{msg.translated}</p>
                  </div>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </main>

        {/* Interaction Area */}
        <footer className="pb-12 px-8 flex flex-col items-center z-10">
          {/* Audio Visualizer */}
          <div className="w-full h-8 flex items-center justify-center gap-1.5 mb-8">
            {[2, 4, 6, 8, 4, 6, 2].map((h, i) => (
              <motion.div 
                key={i}
                animate={isListening ? { height: [h*2, h*4, h*2] } : { height: h*2 }}
                transition={{ duration: 0.5, repeat: Infinity, delay: i * 0.1 }}
                className={`w-[2px] rounded-full ${isListening && i === 3 ? 'bg-orange-500' : 'bg-[#222]'}`}
              />
            ))}
          </div>

          {/* Main Action Button */}
          <button 
            onClick={toggleListening}
            className={`w-24 h-24 rounded-full flex items-center justify-center transition-all duration-300 shadow-2xl ${
              isListening 
                ? "bg-orange-600 shadow-[0_0_40px_rgba(234,88,12,0.3)] scale-105" 
                : "bg-white shadow-[0_0_40px_rgba(255,255,255,0.1)] hover:scale-105 active:scale-95"
            } group`}
          >
            <div className={`w-20 h-20 rounded-full border border-black/10 flex items-center justify-center ${isListening ? 'border-white/20' : ''}`}>
              {isListening ? (
                <MicOff size={32} className="text-white" />
              ) : (
                <Mic size={32} className="text-black" />
              )}
            </div>
          </button>
          
          <span className={`mt-6 text-[11px] uppercase tracking-[0.3em] font-bold transition-colors ${isListening ? 'text-orange-500 animate-pulse' : 'text-[#444]'}`}>
            {isListening ? "Listening..." : "Tap to Speak"}
          </span>

          {/* Bottom Notch */}
          <div className="mt-8 w-32 h-1 bg-[#111] rounded-full mx-auto"></div>
        </footer>

        {/* Glossy Overlay */}
        <div className="absolute inset-0 pointer-events-none bg-gradient-to-b from-white/5 to-transparent h-1/2 rounded-t-[48px]" />
      </div>
    </div>
  );
};

export default App;
