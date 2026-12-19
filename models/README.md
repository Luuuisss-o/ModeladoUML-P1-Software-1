# Modelo propio del equipo

Copiá acá el modelo entrenado en Colab (`training/finetune_colab.ipynb` del repositorio parcial_sw) con el nombre **`assistant.gguf`**:

```
models/assistant.gguf
```

Después:

```bash
docker compose --env-file .env up ollama-import      # lo registra en Ollama como "uml-equipo"
```

- La web lo ofrece como **Modelo propio (Gemma entrenado)** en el selector de IA del chat.
- Los celulares lo descargan de `GET /models/assistant/download` (verifican el SHA-256) y lo ejecutan localmente.
- El archivo no se versiona (`.gitignore`): pesa alrededor de 0,8 GB.
