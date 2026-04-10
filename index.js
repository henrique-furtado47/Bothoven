const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  MessageFlags,
} = require("discord.js");
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  StreamType,
} = require("@discordjs/voice");
const https = require("https");
const ytDlp = require("yt-dlp-exec");
const YouTube = require("youtube-sr").default;
const ffmpegPath = require("ffmpeg-static");
const fs = require("fs");
const path = require("path");

if (!ffmpegPath) {
  console.error("❌ FFmpeg não foi encontrado.");
  process.exit(1);
}

process.env.FFMPEG_PATH = ffmpegPath;

// Carregar token do .env
const envPath = path.join(__dirname, ".env");
const envContent = fs.readFileSync(envPath, "utf-8");
const TOKEN = envContent.match(/DISCORD_TOKEN=(.+)/)?.[1]?.trim();

if (!TOKEN || TOKEN === "seu_token_aqui") {
  console.error("❌ Configure o DISCORD_TOKEN no arquivo .env");
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

// Fila de músicas por servidor
const queues = new Map();

function getQueue(guildId) {
  if (!queues.has(guildId)) {
    queues.set(guildId, {
      songs: [],
      player: null,
      connection: null,
      playing: false,
    });
  }

  return queues.get(guildId);
}

function isUrl(input) {
  try {
    new URL(input);
    return true;
  } catch {
    return false;
  }
}

function ytDlpOptions(extraOptions = {}) {
  return {
    noPlaylist: true,
    quiet: true,
    jsRuntimes: process.env.YTDLP_JS_RUNTIMES || "node",
    ...extraOptions,
  };
}

function buildCookieOptionCandidates() {
  const candidates = [];
  const cookiesPath = path.join(__dirname, "cookies.txt");

  if (fs.existsSync(cookiesPath)) {
    candidates.push({ cookies: cookiesPath });
  }

  const browserFromEnv = process.env.YTDLP_COOKIES_FROM_BROWSER?.trim();
  if (browserFromEnv) {
    candidates.push({ cookiesFromBrowser: browserFromEnv });
  } else {
    candidates.push(
      { cookiesFromBrowser: "firefox" },
      { cookiesFromBrowser: "edge" },
      { cookiesFromBrowser: "chrome" },
    );
  }

  candidates.push({});
  return candidates;
}

function toErrorMessage(error) {
  return (
    error?.stderr?.split("\n").slice(-1)[0] ||
    error?.shortMessage ||
    error?.message ||
    String(error)
  );
}

async function getHttpStream(url, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, (response) => {
      const statusCode = response.statusCode || 0;

      if (statusCode >= 300 && statusCode < 400 && response.headers.location) {
        if (redirectCount >= 5) {
          reject(new Error("Too many redirects while opening audio stream."));
          return;
        }

        const redirectedUrl = new URL(
          response.headers.location,
          url,
        ).toString();
        resolve(getHttpStream(redirectedUrl, redirectCount + 1));
        return;
      }

      if (statusCode !== 200) {
        reject(new Error(`Status code: ${statusCode}`));
        return;
      }

      resolve(response);
    });

    request.on("error", reject);
  });
}

async function getVideoInfo(input) {
  if (isUrl(input)) {
    const info = await ytDlp(
      input,
      ytDlpOptions({
        dumpSingleJson: true,
        skipDownload: true,
      }),
    );

    return {
      title: info.title || "Vídeo do YouTube",
      url: info.webpage_url || input,
    };
  }

  const results = await YouTube.search(input, {
    limit: 1,
    type: "video",
  });

  if (results.length === 0) {
    return null;
  }

  return {
    title: results[0].title,
    url: results[0].url,
  };
}

async function resolveAudioStream(videoUrl) {
  const errors = [];
  let audioUrl = null;

  for (const cookieOptions of buildCookieOptionCandidates()) {
    try {
      audioUrl = await ytDlp(
        videoUrl,
        ytDlpOptions({
          getUrl: true,
          format: "bestaudio/best",
          retries: 10,
          fragmentRetries: 10,
          ...cookieOptions,
        }),
      );
      break;
    } catch (error) {
      errors.push(toErrorMessage(error));
    }
  }

  if (!audioUrl) {
    throw new Error(
      `Não foi possível acessar o YouTube. Configure cookies.txt ou YTDLP_COOKIES_FROM_BROWSER. Último erro: ${errors.at(-1) || "desconhecido"}`,
    );
  }

  const resolvedUrl = String(audioUrl).trim().split("\n")[0];

  if (!resolvedUrl) {
    throw new Error("Não foi possível resolver a URL do áudio.");
  }

  return getHttpStream(resolvedUrl);
}

// Registrar slash commands
const commands = [
  new SlashCommandBuilder()
    .setName("play")
    .setDescription("Toca um vídeo do YouTube no canal de voz")
    .addStringOption((opt) =>
      opt
        .setName("url")
        .setDescription("URL ou termo de busca do YouTube")
        .setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Pula a música atual"),
  new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Para a música e limpa a fila"),
  new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Mostra a fila de músicas"),
  new SlashCommandBuilder()
    .setName("pause")
    .setDescription("Pausa a música atual"),
  new SlashCommandBuilder()
    .setName("resume")
    .setDescription("Retoma a música pausada"),
].map((cmd) => cmd.toJSON());

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(TOKEN);

  try {
    console.log("🔄 Registrando slash commands...");
    await rest.put(Routes.applicationCommands(client.user.id), {
      body: commands,
    });
    console.log("✅ Slash commands registrados!");
  } catch (err) {
    console.error("Erro ao registrar commands:", err);
  }
}

async function playSong(guildId, interaction) {
  const queue = getQueue(guildId);

  if (queue.songs.length === 0) {
    queue.playing = false;
    if (queue.connection) {
      queue.connection.destroy();
      queue.connection = null;
    }
    queues.delete(guildId);
    return;
  }

  const song = queue.songs[0];
  queue.playing = true;

  try {
    const stream = await resolveAudioStream(song.url);

    stream.on("error", (err) => {
      console.error("Erro no stream:", err.message);
      queue.songs.shift();
      void playSong(guildId, interaction).catch((playError) => {
        console.error("Erro ao avançar a fila:", playError);
      });
    });

    const resource = createAudioResource(stream, {
      inputType: StreamType.Arbitrary,
    });

    queue.player.play(resource);
    queue.connection.subscribe(queue.player);
  } catch (err) {
    console.error("Erro ao tocar:", err);
    queue.songs.shift();
    await playSong(guildId, interaction);
  }
}

client.once("clientReady", async () => {
  console.log(`🤖 Bot online como ${client.user.tag}`);
  await registerCommands();
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const { commandName, guildId } = interaction;

  // --- PLAY ---
  if (commandName === "play") {
    const voiceChannel = interaction.member?.voice?.channel;

    if (!voiceChannel) {
      return interaction.reply({
        content: "❌ Você precisa estar em um canal de voz!",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply();

    const input = interaction.options.getString("url", true);
    let songInfo;

    try {
      songInfo = await getVideoInfo(input);

      if (!songInfo) {
        return interaction.editReply("❌ Nenhum resultado encontrado.");
      }
    } catch (err) {
      console.error("Erro na busca:", err);
      return interaction.editReply("❌ Erro ao buscar o vídeo.");
    }

    const queue = getQueue(guildId);
    queue.songs.push(songInfo);

    // Se não tem conexão, criar uma
    if (!queue.connection) {
      queue.connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: guildId,
        adapterCreator: interaction.guild.voiceAdapterCreator,
      });

      queue.player = createAudioPlayer();

      queue.player.on(AudioPlayerStatus.Idle, () => {
        queue.songs.shift();
        void playSong(guildId, interaction).catch((err) => {
          console.error("Erro ao tocar próxima música:", err);
        });
      });

      queue.player.on("error", (err) => {
        console.error("Erro no player:", err);
        queue.songs.shift();
        void playSong(guildId, interaction).catch((playError) => {
          console.error("Erro ao avançar a fila:", playError);
        });
      });
    }

    if (!queue.playing) {
      await playSong(guildId, interaction);
      await interaction.editReply(`🎵 Tocando: **${songInfo.title}**`);
    } else {
      await interaction.editReply(
        `➕ Adicionado à fila: **${songInfo.title}** (posição ${queue.songs.length})`,
      );
    }
  }

  // --- SKIP ---
  if (commandName === "skip") {
    const queue = getQueue(guildId);

    if (!queue.playing) {
      return interaction.reply({
        content: "❌ Não tem nada tocando.",
        flags: MessageFlags.Ephemeral,
      });
    }

    queue.player.stop();
    await interaction.reply("⏭️ Música pulada!");
  }

  // --- STOP ---
  if (commandName === "stop") {
    const queue = getQueue(guildId);

    if (!queue.connection) {
      return interaction.reply({
        content: "❌ O bot não está conectado.",
        flags: MessageFlags.Ephemeral,
      });
    }

    queue.songs = [];
    queue.player?.stop();
    queue.connection?.destroy();
    queues.delete(guildId);
    await interaction.reply("⏹️ Música parada e fila limpa!");
  }

  // --- QUEUE ---
  if (commandName === "queue") {
    const queue = getQueue(guildId);

    if (queue.songs.length === 0) {
      return interaction.reply({
        content: "📭 A fila está vazia.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const list = queue.songs
      .map((s, i) => `${i === 0 ? "▶️" : `${i}.`} ${s.title}`)
      .slice(0, 10)
      .join("\n");

    await interaction.reply(`🎶 **Fila de músicas:**\n${list}`);
  }

  // --- PAUSE ---
  if (commandName === "pause") {
    const queue = getQueue(guildId);

    if (!queue.playing) {
      return interaction.reply({
        content: "❌ Não tem nada tocando.",
        flags: MessageFlags.Ephemeral,
      });
    }

    queue.player.pause();
    await interaction.reply("⏸️ Música pausada!");
  }

  // --- RESUME ---
  if (commandName === "resume") {
    const queue = getQueue(guildId);

    if (!queue.player) {
      return interaction.reply({
        content: "❌ Não tem nada para retomar.",
        flags: MessageFlags.Ephemeral,
      });
    }

    queue.player.unpause();
    await interaction.reply("▶️ Música retomada!");
  }
});

client.login(TOKEN);
