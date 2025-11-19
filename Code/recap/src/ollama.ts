// Import only the *type* "Message" from types
import type { Message } from "./types"

// The address of our Ollama API.
// Because we opened an SSH tunnel, our local port 11434 is connected
// to the remote machine's 11434, so sending a request here reaches the GPU server.
const OLLAMA_API_URL = "http://localhost:11434/api/chat"; 


/*
  Reminder about the Message type:

  export type Message = {
    role: "assistant" | "user" | "system";
    content: string;
  };

  Each message is an object with:
  - role: who said it
  - content: the actual text
*/


// Export the function so we can call it from other files.
// The function is marked "async", meaning it uses "await" inside and returns a Promise.
// It takes an array of messages and returns a Promise that resolves to a string.
export async function fetchChatCompletion(messages: Message[]): Promise<string> {

    // Print to the console what messages we are sending.
    // This is very useful for debugging.
    console.log("Calling Ollama with messages:", messages);

    // Start error handling: if anything inside this block fails,
    // the code will jump to the "catch" block.
    try { 

        // Make a POST request to the Ollama API.
        // "await" pauses execution until the response comes back.
        const response = await fetch(OLLAMA_API_URL, {

            // We are sending data to the server, so we use POST.
            method: "POST",

            // Tell the server we are sending JSON in the request body.
            headers: { "Content-Type": "application/json" },

            // Convert our JS object into a JSON string, because HTTP requests
            // cannot send raw objects — only strings.
            body: JSON.stringify({
                model: "llama3.2:latest",  // Specify which LLM model to run.
                messages: messages,        // The conversation so far (history).
                stream: false              // Request full output instead of streaming tokens one by one.
            })
        });

        // Check if the server responded with a non-2xx status code (error).
        // If response.ok is false, something went wrong (e.g. 500, 404, etc.)
        if (!response.ok) {

            // Read the server's error message (if any) as plain text.
            const errorText = await response.text();

            // Log the HTTP status code and server's error text.
            console.error("Ollama API error:", response.status, errorText);

            // Throw an error to jump into the "catch" block below.
            throw new Error(`Ollama API error: ${response.status}`)
        }

        // If the HTTP request was successful, read the response as JSON.
        // This converts the returned JSON string into a JavaScript object.
        const data = await response.json();

        // Show the whole returned data object for debugging.
        console.log("Ollama response:", data);

        // Ollama's response format contains the assistant message inside:
        // data.message.content
        const assistantMessage = data.message.content;

        // Return only the assistant's text to the caller.
        return assistantMessage;

    } catch (error) {
        // If anything goes wrong (network error, JSON error, thrown error),
        // we end up here.

        // Log the full error for debugging.
        console.error("Error calling Ollama:", error);

        // Return a friendly fallback message to the UI.
        // This avoids crashing the app.
        return "Error while connecting to the language model. Probably ssh tunnel is not active.";
    }

}

/* HELPFUL PSEUDO-CODE TO UNDERSTAND THE STAGES

FUNCTION fetchChatCompletion(messages):

    PRINT "I am sending these messages:", messages

    TRY:

        SEND an HTTP POST request to OLLAMA_API_URL
            with JSON body:
                {
                  model: "llama3.2:latest",
                  messages: messages,
                  stream: false
                }

        WAIT for the server to answer
        SAVE the answer as response

        IF the server replied with an error code:
            READ the error message from the server
            PRINT "Server error:", error code, error message
            STOP and go to CATCH block

        OTHERWISE:
            CONVERT the response from JSON TEXT → JavaScript OBJECT
            PRINT "Server replied with:", data

            assistantMessage = data.message.content
            RETURN assistantMessage

    CATCH ANY ERROR:
        PRINT "Something went wrong:", error
        RETURN "Could not reach the model. Maybe the SSH tunnel is not active."

*/

/*

THIS FUNCTION IS ESSENTIALLY DOING THREE JOBS:

    1. Prepare and send an API request

It sends POST request to: http://localhost:11434/api/chat
... with a JSON body like:
{
  "model": "llama3.2:latest",
  "messages": [ ... ],
  "stream": false
}

So the function mostly just uses fetch() to talk to the Ollama server.


    2. Extract the assistant’s reply from the JSON

Ollama replies with JSON like:

{
  "message": {
    "role": "assistant",
    "content": "Hello!"
  }
}

Our function pulls out: data.message.content
... and returns the string "Hello!" (the content)

    3. Handle errors and print logs.
*/