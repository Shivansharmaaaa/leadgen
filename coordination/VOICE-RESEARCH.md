# Making the voice agent sound human: what the research says

Written by A, 2 January 2027. A read the parts of each paper that bear on us, not every page. "Build" lines are A's proposals, not the papers' words.

## Most useful first

### 1. Our voice is a reading voice
Five voice systems were rated in five roles. One was **Kokoro with `af_heart`, the voice we use**: good at reading aloud and as an assistant, poor at conversation, and lower on naturalness. ([2606.31729](https://arxiv.org/abs/2606.31729), 150 listeners)
**Build:** change the voice model; tuning Kokoro won't fix this. ZONOS3-Mini first (A-16).

### 2. In customer-service calls, people prefer quicker speech, fewer pauses and more melody
Six commercial systems against actors, over a simulated phone line. Listeners tended to choose faster speech and fewer pauses between clauses. For "who would you rather talk to", they also chose more pitch variation and endings that fall. ElevenLabs v4 Turbo was among the systems; Cartesia Sonic 3.6 came first and was chosen about as often as the real actor (49%). Different voices of one system varied almost as much as different systems. The automatic quality scores did not predict what people preferred. ([2611.16051](https://arxiv.org/abs/2611.16051); listening tests of single turns, so these are links, not proof of cause)
**Build:** cut the silence we add between sentences, don't slow down in general, try several voices of each model, and judge through an 8 kHz phone filter. Ask "which would you rather talk to?", not only "which sounds human?".

### 3. A sentence needs the conversation around it
Without context, listeners could not choose between Sesame's generated speech and real recordings. Given the previous 90 seconds, they consistently preferred the real ones. What is still missing is the right tone for the moment. ([Sesame](https://www.sesame.com/research/crossing_the_uncanny_valley_of_voice), 80 listeners)
**Build:** don't synthesise each sentence alone. Give the voice model the reply so far, and the earlier turns where the model takes them.

### 4. Train the wording, don't only prompt it
A 1B Llama model, the same family as ours, was trained to answer in a spoken style. With the right settings, 100 examples were enough for over 90% conversational replies, well above the untrained model. ([2507.04889](https://arxiv.org/abs/2507.04889); "conversational" was measured by a reading-ease score)
**Build:** we already have `finetune/`. Add a few hundred examples of short spoken replies that don't repeat the caller ("You're saying that…") and don't ask the same question twice. This aims at the worst fault in Shivansh's last call.

### 5. Match the caller's pace
People adjust their speed, sentence length and density to each other. A robot that did the same was interrupted less and rated a better teammate. ([2612.12466](https://arxiv.org/abs/2612.12466), 43 people, a robot in a team task rather than a phone call)
**Build:** measure the caller's words per minute and turn length, then move our speed and reply length part of the way towards them, within limits. Keep times, prices and safety lines clear.

### 6. Fillers: few, placed by rule, never by prompt
Models told to add "um" put most of them on the first word of a turn, which people don't do. A simple rule spread them more naturally. ([2610.11015](https://arxiv.org/abs/2610.11015), about simulated callers)
An agent with "uh" and "um" kept its rating for competence while the fluent one's fell, but it was **not** rated more human. ([2507.18315](https://arxiv.org/abs/2507.18315), 56 people)
**Build:** at most one per reply, only where there is a real wait, never in a phone number, time, price, name or safety line. Lowest priority.

### 7. Know when the caller has finished from the sound, not only the words
Smart Turn v3 listens to the sound itself. It has 8 million parameters, an 8 MB file, and a BSD 2-clause licence that allows business use. Its makers say 12 ms on a processor. ([model](https://huggingface.co/pipecat-ai/smart-turn-v3))
Predicting the end early and starting the reply before it saved about 505 ms on average, for 28% more wasted work. (Udupa et al., cited in the survey [2609.30798](https://arxiv.org/abs/2609.30798))
**Build:** try Smart Turn beside our silence rule. We already start replies early; keep that.

### 8. Don't expect a model to hear a frustrated caller
Eight models that hear audio directly noticed mild frustration in the voice in at most 3.1% of clips when the words were neutral. People judged it correctly 65% of the time. ([2611.02893](https://arxiv.org/abs/2611.02893))
In another test, all 28 systems were more likely to carry out a routine request when the sound of the call called for protection than to over-react on a clean call. ([2609.35922](https://arxiv.org/abs/2609.35922))
**Build:** keep our safety rules on the words, and don't claim that the agent hears emotion.

## Where research is going
Most new papers are about "full-duplex" models: one model that listens and talks at the same time, says "mm-hm" and gives way when interrupted. Examples: [Fish Audio Realtime1-Mini](https://arxiv.org/abs/2612.21664), open, 35 billion parameters, too big for our laptops, and [DuplexPO](https://arxiv.org/abs/2607.07148), which learns when to speak separately from what to say. Better timing often costs them reasoning and following instructions, which bookings and safety depend on. **Advice: keep our separate parts for now.**

## Order A suggests
1. Stop it hearing itself (A-15).
2. New voice, with context across sentences (1 and 3).
3. Shorter gaps and a quicker start (2 and 7).
4. Train the wording (4).
5. Pace matching (5), then fillers (6).

It must still say that it is an AI when asked.
