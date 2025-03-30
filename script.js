document.addEventListener('DOMContentLoaded', async () => {
  const notepad = document.getElementById('notepad');
  const status = document.getElementById('status');
  const usersOnlineSpan = document.getElementById('users-online-count');
  const userTypingSpan = document.getElementById('user-typing');

  let allowedWordsSet = new Set();
  let profaneWordsSet = new Set();
  let wordsLoaded = false;
  let typingTimeout;
  let lastSentContent = ''; // Track last successfully sent content
  let validationTimeout; // Moved declaration here

  // --- Fetch word lists ---
  async function loadWordLists() {
    try {
      const [wordsResponse, profaneResponse] = await Promise.all([
        fetch('/words.json'),
        fetch('/profane_words.json')
      ]);

      if (!wordsResponse.ok) throw new Error(`Failed to load words.json: ${wordsResponse.statusText}`);
      if (!profaneResponse.ok) throw new Error(`Failed to load profane_words.json: ${profaneResponse.statusText}`);

      const allowedWordsArray = await wordsResponse.json();
      const profaneWordsObject = await profaneResponse.json(); // Assuming format {"words": [...]}

      // Ensure the data structures are correct before creating Sets
       if (!Array.isArray(allowedWordsArray)) {
           throw new Error('words.json is not a JSON array.');
       }
       if (!profaneWordsObject || !Array.isArray(profaneWordsObject.words)) {
            throw new Error('profane_words.json does not have the expected format { "words": [...] }.');
       }

      allowedWordsSet = new Set(allowedWordsArray.map(word => word.toLowerCase()));
      profaneWordsSet = new Set(profaneWordsObject.words.map(word => word.toLowerCase()));

      wordsLoaded = true;
      console.log("Word lists loaded successfully.");
      // Initial validation if notepad has content on load (e.g., from state)
      // This call is safe now because validationTimeout is declared above.
      validateAndUpdate(false); // Validate initial content without sending

    } catch (error) {
      console.error("Error loading word lists:", error);
      status.textContent = "Error loading word lists. Validation disabled.";
      status.style.color = 'red';
      // Decide how to proceed - disable validation?
      wordsLoaded = false; // Explicitly mark as not loaded
    }
  }
  // --- End Fetch word lists ---

  // Initialize WebSocket connection
  const room = new WebsimSocket();
  await room.initialize();

  let username;
  // Removed typingTimeout and lastSentContent declaration from here, moved up.

  try {
    username = (await window.websim.getUser()).username;
  } catch (error) {
    console.error("Failed to get username from websim:", error);
    username = "Anonymous" + Math.floor(Math.random() * 1000);
  }

  // Initialize or update user presence
  room.updatePresence({
    username: username,
    typing: false,
    cursor: 0,
    connected: true
  });

  // Subscribe to presence to see other users
  room.subscribePresence((currentPresence) => {
    // Get count of online users
    const onlineUsers = Object.values(currentPresence).filter(p => p.connected).length;
    usersOnlineSpan.textContent = onlineUsers;

    // Show who is typing
    const typingUsers = Object.values(currentPresence)
      .filter(p => p.typing && p.username !== username)
      .map(p => p.username);

    if (typingUsers.length > 0) {
      userTypingSpan.textContent = typingUsers.join(", ") + " is typing...";
    } else {
      userTypingSpan.textContent = "";
    }
  });

  // Subscribe to room state to get shared notepad content
  room.subscribeRoomState((currentRoomState) => {
    if (currentRoomState && currentRoomState.content !== undefined && currentRoomState.content !== notepad.value) {
      // Only update if content differs and it wasn't the last content *we* sent successfully
       if (currentRoomState.content !== lastSentContent) {
          const currentPosition = notepad.selectionStart;
          notepad.value = currentRoomState.content;
           // Try to restore cursor position, might be imperfect with remote changes
          try {
           notepad.setSelectionRange(currentPosition, currentPosition);
          } catch (e) { console.warn("Couldn't restore cursor position."); }
          // Re-validate content received from others
          // This call is safe now because validationTimeout is declared above.
          validateAndUpdate(false); // Don't send update back
      }
    } else if (!currentRoomState || currentRoomState.content === undefined) {
        // Handle initial empty state or reset
        notepad.value = '';
        lastSentContent = '';
        // This call is safe now because validationTimeout is declared above.
        validateAndUpdate(false);
    }
  });

  // --- Validation Logic ---
  function isEmoji(str) {
      // Regex to check if the string consists ONLY of emojis and typical modifiers/joiners
      // This is a simplified check and might not cover all edge cases.
      return /^[\p{Emoji}\uFE0F\u200D]+$/u.test(str);
  }

  function validateContent(text) {
      if (!wordsLoaded) return { valid: true }; // Skip validation if lists failed to load

      // \p{L} = Unicode Letters, \p{N} = Unicode Numbers, \p{Emoji} = Unicode Emoji
      // This regex tries to capture sequences of letters, numbers, or emojis as "words"
      // It's imperfect, especially with mixed emoji/text or complex scripts.
      // A simpler split by space might be more robust: const words = text.split(/[\s\n]+/);
      const words = text.split(/[\s\n]+/); // Use simpler space/newline split

      for (const rawWord of words) {
          if (rawWord.trim() === '') continue;

          // More aggressive trim: remove leading/trailing non-letter/number/emoji
          // Keep original word for error message
          const word = rawWord.replace(/^[^\p{L}\p{N}\p{Emoji}]+|[^\p{L}\p{N}\p{Emoji}]+$/gu, '').toLowerCase();

          if (word === '') continue; // Skip if only punctuation/symbols

          // 1. Check if it's purely an emoji (and not profane)
          if (isEmoji(word)) {
              if (profaneWordsSet.has(word)) { // Check if the specific emoji sequence is banned
                  return { valid: false, word: rawWord };
              }
              continue; // Allow emoji
          }

          // 2. Check profanity
          if (profaneWordsSet.has(word)) {
              return { valid: false, word: rawWord };
          }

          // 3. Check if allowed word
          if (!allowedWordsSet.has(word)) {
               return { valid: false, word: rawWord };
          }
      }
      return { valid: true };
  }
  // --- End Validation Logic ---

  // --- Debounced Validation and Update ---
   // Moved declaration: let validationTimeout;
   function validateAndUpdate(sendUpdate = true) {
       clearTimeout(validationTimeout); // Safe to use here now
       validationTimeout = setTimeout(() => {
           const currentContent = notepad.value;
           const validationResult = validateContent(currentContent);

           if (validationResult.valid) {
               status.textContent = 'Validating...'; // Intermediate state
               status.style.color = '#404040';
               notepad.style.borderColor = ''; // Reset border

               if (sendUpdate && currentContent !== lastSentContent) {
                   status.textContent = 'Saving...';
                   room.updateRoomState({ content: currentContent });
                   lastSentContent = currentContent; // Update last sent content *after* successful send attempt
                   setTimeout(() => {
                       // Check if the status is still 'Saving...' before changing it
                       if (status.textContent === 'Saving...') {
                            status.textContent = 'All changes saved';
                            status.style.color = '#000';
                       }
                   }, 800); // Increased delay slightly
               } else if (!sendUpdate) {
                    // Don't override status if it's already showing an error or saving
                    if (status.textContent === 'Validating...' || status.textContent === 'Loading...' || status.textContent === 'Ready') {
                       status.textContent = 'Ready'; // Content loaded/validated, not sending
                       status.style.color = '#000';
                    }
               } else if (status.textContent === 'Validating...' || status.textContent === 'Ready' || status.textContent === 'All changes saved'){ // Only update if not saving or error
                    status.textContent = 'All changes saved'; // Content is valid but hasn't changed since last save
                     status.style.color = '#000';
               }

           } else {
               status.textContent = `Invalid word: "${validationResult.word}"`;
               status.style.color = 'red';
               notepad.style.borderColor = 'red';
               // Do not update room state if content is invalid
           }
       }, 300); // Debounce validation slightly
   }
   // --- End Debounced Validation ---


  // Handle user input
  notepad.addEventListener('input', () => {
    validateAndUpdate(); // Validate and potentially send update

    // Typing indicator logic (runs independently of validation)
    room.updatePresence({ typing: true });
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
      room.updatePresence({ typing: false });
    }, 2000);
  });

  // Handle cursor position changes
  notepad.addEventListener('click', updateCursorPosition);
  notepad.addEventListener('keyup', updateCursorPosition); // Use keyup for more reliable position after typing/deleting

  function updateCursorPosition() {
    room.updatePresence({
      cursor: notepad.selectionStart
    });
  }

  // Window control buttons
  document.getElementById('minimize').addEventListener('click', () => {
    // Minimalist minimize effect: slightly fade
    document.querySelector('.container').style.transition = 'opacity 0.5s ease-out';
    document.querySelector('.container').style.opacity = "0.7";
    setTimeout(() => {
      document.querySelector('.container').style.opacity = "1";
    }, 500);
  });

  document.getElementById('close').addEventListener('click', () => {
    // Quick shrink and fade
    const container = document.querySelector('.container');
    container.style.transition = 'transform 0.3s ease-in, opacity 0.3s ease-in';
    container.style.transform = 'scale(0.8)';
    container.style.opacity = '0';
    // Note: This just hides it visually. A real close would need more logic.
     setTimeout(() => {
        // Optional: Reset styles if needed later, or perhaps hide completely
        // container.style.display = 'none';
        // For now, just leave it hidden with opacity 0 and scaled down.
     }, 300);
  });

  // Profile button
  document.getElementById('profile').addEventListener('click', async () => {
    try {
      const user = await window.websim.getUser();
      window.open(`https://websim.ai/@${user.username}`, '_blank');
    } catch (error) {
      console.error("Could not open profile:", error);
      alert("Could not get user profile information.");
    }
  });

  // --- Load words initially ---
  loadWordLists();
});