// Import tools from XState:
// - assign: to update the machine's context (its memory) in a safe way
// - createActor: to run a machine (not used in this file but often used elsewhere)
// - setup: to configure types, actions, and actors before creating the machine
// - fromPromise: to wrap async functions (like API calls) as XState "actors"
import { assign, createActor, setup, fromPromise } from "xstate";

// Import the speechstate machine, which handles ASR (speech-to-text) + TTS (text-to-speech)
// and emits events like ASRTTS_READY, RECOGNISED, LISTEN_COMPLETE, SPEAK_COMPLETE, etc.
import { speechstate } from "speechstate";

// Type for configuration/settings that the speechstate machine expects
import type { Settings } from "speechstate";

// Types for this dialogue manager:
// - DMEvents: all possible events the DM can receive
// - DMContext: the shape of the DM's context (its memory)
// - Message: one chat message in the conversation history (role + content)
import type { DMEvents, DMContext, Message } from "./types";

// Azure Speech key (kept in a separate file for security/organization)
import { KEY } from "./azure";

// Helper function that calls the Ollama API and returns the assistant's text reply
import { fetchChatCompletion } from "./ollama";


// ---------- AZURE + SPEECHSTATE SETTINGS ----------

// Credentials to get tokens from Azure Speech service.
const azureCredentials = {
  // Endpoint for requesting an access token in the "northeurope" region.
  endpoint:
    "https://northeurope.api.cognitive.microsoft.com/sts/v1.0/issuetoken",
  // The subscription key, imported from a local file.
  key: KEY,
};

// Configuration object for the speechstate machine.
// This tells it how to connect to Azure Speech, which locale to use, etc.
const settings: Settings = {
  azureCredentials: azureCredentials, // Provide credentials defined above
  azureRegion: "northeurope",         // Azure region where your resource lives
  asrDefaultCompleteTimeout: 0,       // When ASR decides an utterance is "complete" (0 = default behavior)
  asrDefaultNoInputTimeout: 8000,    // Milliseconds to wait for user speech before "no input" (15 seconds)
  locale: "en-US",                    // Language for ASR and TTS
  ttsDefaultVoice: "en-US-DavisNeural", // Default TTS voice to use when speaking
};


// ---------- DIALOGUE MANAGER STATE MACHINE ----------

// Define and configure the DM machine using XState's setup helper.
const dmMachine = setup({
  // ---- TYPES SECTION ----
  // This connects our TypeScript types to the machine.
  types: {
    // Tell XState: "The context (memory) of this machine looks like DMContext."
    // We use "{} as DMContext" just to provide the shape/type, not actual data.
    context: {} as DMContext,

    // Tell XState: "The events this machine can handle are described by DMEvents."
    events: {} as DMEvents,
  },

  // ---- ACTIONS SECTION ----
  // Actions are small side-effect functions the machine can run
  // when entering states or performing transitions.
  actions: {
    // Prepare the speechstate machine (ASR + TTS).
    // This usually initializes audio, gets tokens, etc.
    sst_prepare: ({ context }) =>
      context.spstRef.send({ type: "PREPARE" }),

    // Tell the speechstate machine to speak text out loud.
    // It prefers any "value" passed with the event; otherwise it uses
    // the content of the last message in the conversation history.
    sst_speak: ({ context, event }) =>
      context.spstRef.send({
        type: "SPEAK",
        value: {
          // (event as any).value: if the event has a "value" field, use it as utterance
          // || : otherwise (if there is no event value)
          // context.messages[context.messages.length - 1].content:
          // use the content of the last message in the history
          utterance:
            (event as any).value ||
            context.messages[context.messages.length - 1].content,
        },
      }),

    // Tell speechstate to start listening (activate ASR).
    sst_listen: ({ context }) =>
      context.spstRef.send({ type: "LISTEN" }),
  },

  // ---- ACTORS SECTION ----
  // Actors are long-running / async helpers (e.g., API calls) that the machine can invoke.
  actors: {
    // "chatCompletion" is an async actor that calls the Ollama API.
    chatCompletion: fromPromise(
      // The async function the actor will run.
      // XState will pass an object with "input" when we invoke this actor.
      async ({ input }: { input: { messages: Message[] } }) => {
        // Use our helper function to send the full conversation history to the LLM.
        const response = await fetchChatCompletion(input.messages);

        // Return the LLM's reply string.
        // This will appear later as event.output in the onDone handler.
        return response;
      }
    ),
  },

  // End of setup configuration; now we define the actual state machine.
}).createMachine({
  // A simple identifier for this machine.
  id: "DM",

  // Define the initial context (memory) when the machine starts.
  // "spawn" allows us to start child actors (like speechstate) from here.
  context: ({ spawn }) => ({
    // spstRef: a reference to the running speechstate child machine.
    // We pass our settings as "input".
    spstRef: spawn(speechstate, { input: settings }),

    // lastResult: will store the last recognized utterance from ASR.
    lastResult: "",

    // informationState: initialize with a default value for latestMove.
    informationState: { latestMove: "" },

    // messages: the conversation history between system, user, and assistant.
    // This will be sent to the LLM each time we ask for a new completion.
    messages: [
      // First, a system message that defines how the assistant should behave.
      {
        role: "system", // LLM instruction, not visible as a normal turn to the user.
        content:
          "You are a voice assistant. You sound like a CIA debrief personnel who likes snappy and smart comments. Keep your responses very brief please. When you hear an empty string from the user, you will say: 'Awaiting inquiry, sir!' Otherwise, if the prompt is non-empty, say 'This answer is concluded. Over.' after every generation.",
      },
      // Second, an initial assistant message (a greeting).
      {
        role: "assistant", // LLM's first reply
        content: "I am waiting for your request, sir.",
      },
      // Later, user and assistant messages will be appended to this array.
    ],
  }),

  // The first top-level state when the machine starts.
  initial: "Prepare",

  // Define the top-level states of the DM.
  states: {
    // ---- PREPARE STATE ----
    Prepare: {
      // When entering this state, run the "sst_prepare" action.
      // This initializes the speech subsystem.
      entry: "sst_prepare",

      // Event handlers for this state.
      on: {
        // When we receive ASRTTS_READY from speechstate
        // (meaning both ASR + TTS are ready),
        // transition to the "Loop" state.
        ASRTTS_READY: "Loop",
      },
    },

    // ---- LOOP STATE ----
    // This is a compound (nested) state that represents
    // the main interaction cycle: Speaking → Ask → ChatCompletion → Speaking → ...
    Loop: {
      // When entering Loop, start in the "Speaking" substate.
      initial: "Speaking",

      // Nested states inside Loop.
      states: {
        // ---- SPEAKING SUBSTATE ----
        // Here, the system speaks the last assistant message.
        Speaking: {
          // When we enter Speaking, we want to say the latest assistant message out loud.
          entry: ({ context }) => {
            // Get the last message from the messages[] array.
            const lastMessage =
              context.messages[context.messages.length - 1];

            // The system should only speak if the last message is from the assistant.
            if (lastMessage.role === "assistant") {
              // Tell the speechstate machine to speak this message.
              context.spstRef.send({
                type: "SPEAK",
                value: { utterance: lastMessage.content },
              });
            }
          },

          // When the speaking (TTS) is complete, move on.
          on: {
            // SPEAK_COMPLETE is emitted by speechstate
            // when it finishes TTS playback.
            SPEAK_COMPLETE: "Ask", // Then we transition to Ask state.
          },
        },

        // ---- ASK SUBSTATE ----
        // Here, the system listens to the user and stores their utterance.
        Ask: {
          // On entry, run sst_listen, which tells speechstate to start ASR.
          entry: "sst_listen",

          // Event handlers while we are in Ask.
          on: {
            // When speechstate has recognized user speech, we get RECOGNISED.
            RECOGNISED: {
              // Use assign(...) to update context in an immutable way.
              actions: assign(({ context, event }) => {
                // Extract the recognized text from event.value[0].utterance.
                // If it's missing/undefined, default to "" (empty string).
                const utterance = event.value[0]?.utterance || "";

                // Return the partial context update.
                return {
                  // Store the last recognized utterance in lastResult (optional usage).
                  lastResult: utterance,

                  // Update the messages[] array with the new user message:
                  // 1. copy all existing messages
                  // 2. append a new one with role "user" and the recognized content
                  messages: [
                    ...context.messages,
                    { role: "user" as const, content: utterance },
                  ],
                };
              }),
            },

            ASR_NOINPUT: {
              actions: assign(({ context }) => ({
                  messages: [
                    ...(context.messages),

                    // { role: "assistant", content: "Tell the user that the system didn't hear anything" },
                    // { role: "system", content: "Tell the user that the system didn't hear anything" },
                    { role: "user", content: "Tell the user you didn't hear anything" },
                  ],
                })),
            },
            

            // When listening is fully done (user stopped talking, ASR session ends),
            // transition to the ChatCompletion substate to ask the LLM.
            LISTEN_COMPLETE: "ChatCompletion",
          },
        },

        // ---- CHATCOMPLETION SUBSTATE ----
        // Here, we call the LLM with the full conversation history
        // and wait for its reply.
        ChatCompletion: {
          // invoke: run an async actor while in this state.
          invoke: {
            // Use the "chatCompletion" actor we defined in setup.actors.
            src: "chatCompletion",

            // Provide input to the actor.
            // The actor expects { input: { messages: Message[] } }.
            input: ({ context }) => ({
              // Pass the full conversation history from context.messages.
              messages: context.messages,
            }),

            // If the actor completes successfully (Promise resolved),
            // we handle it in onDone.
            onDone: {
              // After getting the LLM's reply, go back to Speaking,
              // so the assistant's answer can be spoken out loud.
              target: "Speaking",

              // Before transitioning, update the context with the new assistant message.
              actions: assign(({ context, event }) => ({
                // Append the assistant's reply (event.output) to messages[].
                messages: [
                  ...context.messages,
                  {
                    role: "assistant" as const,
                    content: event.output, // This is the string returned by fetchChatCompletion.
                  },
                ],
              })),
            },

            // If the actor fails (e.g., Ollama is down, network error),
            // handle it gracefully in onError.
            onError: {
              // Still go back to Speaking so we keep the loop alive.
              target: "Speaking",

              // Append an error message from the assistant instead of crashing.
              actions: assign(({ context }) => ({
                messages: [
                  ...context.messages,
                  {
                    role: "assistant" as const,
                    content:
                      "I couldn't process that. Please say it again.",
                  },
                ],
              })),
            },
          },
        },
      },
    },
  },
});


const dmActor = createActor(dmMachine, {}).start();

dmActor.subscribe((state) => {
  console.group("State update");
  console.log("State value:", state.value);
  console.log("State context:", state.context);
  console.groupEnd();
});

export function setupButton(element: HTMLButtonElement) {
  element.addEventListener("click", () => {
    dmActor.send({ type: "CLICK" });
  });
  dmActor.subscribe((snapshot) => {
    const meta: { view?: string } = Object.values(
      snapshot.context.spstRef.getSnapshot().getMeta()
    )[0] || {
      view: undefined,
    };
    element.innerHTML = `${meta.view}`;
  });
}
